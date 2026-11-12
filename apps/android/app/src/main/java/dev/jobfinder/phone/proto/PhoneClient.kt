package dev.jobfinder.phone.proto

import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject

/** The server closes a removed phone's socket with this; its handshake then gets HTTP 401. */
const val CLOSE_UNPAIRED = 4001

/** `<PHONE_URL>` as given (".../phone"), without a trailing slash. */
fun normalizeBase(url: String): String = url.trim().trimEnd('/')

fun socketUrl(base: String): String = normalizeBase(base).replaceFirst(Regex("^http", RegexOption.IGNORE_CASE), "ws") + "/ws"

data class Paired(val token: String, val device: String, val server: String)

class PairingException(message: String) : IOException(message)

/** A pairing code (Settings → Phone) → this phone's token, given once: `POST <url>/pair`. */
fun pair(http: OkHttpClient, base: String, code: String, deviceName: String): Paired {
    val body = JSONObject().put("code", code.trim().uppercase()).put("device", deviceName).toString()
    val req = Request.Builder()
        .url("${normalizeBase(base)}/pair")
        .post(body.toRequestBody("application/json".toMediaType()))
        .build()
    http.newCall(req).execute().use { res ->
        val text = res.body.string()
        val json = try {
            JSONObject(text)
        } catch (_: Exception) {
            JSONObject()
        }
        val token = json.optString("token")
        if (!res.isSuccessful || token.isEmpty()) {
            throw PairingException(json.optString("error").ifEmpty { "Pairing failed: HTTP ${res.code}" })
        }
        return Paired(token, json.optString("device"), json.optString("server"))
    }
}

/**
 * The phone's side of the socket, without Android: connects with the device token, says
 * hello, answers pings, sends queued actions once the server has synced, and keeps
 * reconnecting (backoff 1 s → 60 s, at once when asked, e.g. on a network change, and when
 * nothing has arrived for `idleMs`). A removed phone (close 4001, or 401 on connecting)
 * stops for good and says so.
 *
 * Everything runs on one thread of its own; the listener is called on it.
 */
class PhoneClient(
    private val http: OkHttpClient,
    private val base: String,
    private val token: String,
    private val hello: String,
    private val queue: ActionQueue,
    private val listener: Listener,
    private val idleMs: Long = 3 * 60_000,
    private val backoff: Backoff = Backoff(),
) {
    sealed interface State {
        data object Connecting : State
        /** Said hello: the notes are in step. */
        data class Connected(val server: String) : State
        data class Offline(val retryInMs: Long, val reason: String) : State
        data object Unpaired : State
        data object Stopped : State
    }

    interface Listener {
        /** sync, show, remove, result (ping and hello are handled here). */
        fun onFrame(frame: ServerFrame)
        fun onState(state: State)
        /** An action left the queue for the server. */
        fun onSent(act: Act) {}
        /** Any frame arrived (for "last message" in the status screen). */
        fun onReceived(atMs: Long) {}
    }

    private val thread: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "phone-client").apply { isDaemon = true }
    }
    private var socket: WebSocket? = null
    /** Callbacks from an older socket are ignored. */
    private var generation = 0
    @Volatile
    private var ready = false
    private var stopped = false
    private var lastReceived = 0L
    private var retry: ScheduledFuture<*>? = null
    private var watchdog: ScheduledFuture<*>? = null

    @Volatile
    var state: State = State.Stopped
        private set

    /** Connected and synced: an action pressed now is sent right away. */
    val isReady: Boolean get() = ready

    fun start() = run { connect() }

    /** Connect now instead of waiting out the backoff; `fresh` also drops a socket that may have gone stale (a new network). */
    fun reconnectNow(fresh: Boolean = false) = run {
        if (stopped) return@run
        backoff.reset()
        if (socket != null && !fresh) return@run
        drop()
        connect()
    }

    /** Send what's queued, if the socket is ready (call after adding to the queue). */
    fun flush() = run { if (ready) drainQueue() }

    fun stop() {
        run {
            stopped = true
            socket?.close(1000, "bye")
            drop()
            setState(State.Stopped)
        }
        thread.shutdown()
    }

    private fun run(f: () -> Unit) {
        if (!thread.isShutdown) thread.execute(f)
    }

    private fun setState(s: State) {
        state = s
        listener.onState(s)
    }

    private fun connect() {
        if (stopped || socket != null) return
        retry?.cancel(false)
        val gen = ++generation
        setState(State.Connecting)
        val req = Request.Builder().url(socketUrl(base)).header("Authorization", "Bearer $token").build()
        socket = http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = on(gen) {
                received()
                webSocket.send(hello)
                watchdog?.cancel(false)
                watchdog = thread.scheduleWithFixedDelay({ checkIdle(gen) }, idleMs / 6, idleMs / 6, TimeUnit.MILLISECONDS)
            }

            override fun onMessage(webSocket: WebSocket, text: String) = on(gen) { message(webSocket, text) }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) = on(gen) {
                webSocket.close(1000, null)
                if (code == CLOSE_UNPAIRED) unpaired() else lost("closed ($code)")
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = on(gen) {
                if (code == CLOSE_UNPAIRED) unpaired() else lost("closed ($code)")
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = on(gen) {
                if (response?.code == 401) unpaired() else lost(response?.let { "HTTP ${it.code}" } ?: (t.message ?: t.javaClass.simpleName))
            }
        })
    }

    private fun on(gen: Int, f: () -> Unit) = run { if (gen == generation && !stopped) f() }

    private fun received() {
        lastReceived = System.currentTimeMillis()
        listener.onReceived(lastReceived)
    }

    private fun message(ws: WebSocket, text: String) {
        received()
        when (val f = Frames.parse(text) ?: return) {
            ServerFrame.Ping -> ws.send(Frames.pong())
            is ServerFrame.Hello -> {
                backoff.reset()
                setState(State.Connected(f.server))
            }
            is ServerFrame.Sync -> {
                listener.onFrame(f)
                // After the full set, so an action's answer lands on top of it.
                ready = true
                drainQueue()
            }
            else -> listener.onFrame(f)
        }
    }

    private fun drainQueue() {
        val ws = socket ?: return
        // onSent after the queue's lock is released: the listener takes locks of its own.
        queue.drain { act -> ws.send(act.frame()) }.forEach(listener::onSent)
    }

    private fun checkIdle(gen: Int) {
        if (gen != generation || stopped || socket == null) return
        if (System.currentTimeMillis() - lastReceived >= idleMs) {
            // Nothing for too long (the server pings every minute): the socket is dead without knowing it.
            drop()
            connect()
        }
    }

    /** Forget the current socket (closing it hard) and its timers. */
    private fun drop() {
        generation++
        socket?.cancel()
        socket = null
        ready = false
        watchdog?.cancel(false)
        watchdog = null
        retry?.cancel(false)
        retry = null
    }

    private fun lost(reason: String) {
        drop()
        if (stopped) return
        val ms = backoff.next()
        setState(State.Offline(ms, reason))
        retry = thread.schedule({ connect() }, ms, TimeUnit.MILLISECONDS)
    }

    private fun unpaired() {
        drop()
        stopped = true
        setState(State.Unpaired)
        thread.shutdown()
    }
}
