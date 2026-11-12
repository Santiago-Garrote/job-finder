package dev.jobfinder.phone

import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.google.android.material.color.DynamicColors
import dev.jobfinder.phone.proto.Act
import dev.jobfinder.phone.proto.Frames
import dev.jobfinder.phone.proto.NoteIds
import dev.jobfinder.phone.proto.PhoneClient
import dev.jobfinder.phone.proto.PhoneClient.State
import dev.jobfinder.phone.proto.ServerFrame
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient

class App : Application() {
    override fun onCreate() {
        super.onCreate()
        // Material You: the wallpaper's colours where Android has them, else the theme's palette.
        DynamicColors.applyToActivitiesIfAvailable(this)
        Channels.create(this)
        Hub.init(this)
    }
}

/**
 * Keeps the one WebSocket to the server open (PLAN-phone.md, "Why a background service"):
 * a `specialUse` foreground service, so Android leaves it running, with its "Connected"
 * notification in a channel of its own that you turn off once. It reconnects at once when
 * the network changes; PhoneClient does the rest (backoff, idle check, queue).
 */
class ConnectionService : Service() {
    private var client: PhoneClient? = null
    private var network: Network? = null
    private val connectivity by lazy { getSystemService(ConnectivityManager::class.java) }

    private val networkCallback = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(n: Network) {
            val changed = network != null && network != n
            network = n
            client?.reconnectNow(fresh = changed)
        }

        override fun onLost(n: Network) {
            if (n == network) network = null
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        // specialUse exists from Android 14; before that a plain foreground service has no time limit either.
        val type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE else 0
        ServiceCompat.startForeground(this, NoteIds.SERVICE, statusNotification("Connecting…"), type)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val store = Hub.store
        val url = store.url
        val token = store.token
        if (url == null || token == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (client == null) {
            val c = PhoneClient(http, url, token, Frames.hello(deviceName(), appVersion()), Hub.queue, listener)
            client = c
            Hub.client = c
            c.start()
            connectivity.registerDefaultNetworkCallback(networkCallback)
            Hub.redraw()
        } else {
            client?.reconnectNow()
        }
        return START_STICKY
    }

    private val listener = object : PhoneClient.Listener {
        override fun onFrame(frame: ServerFrame) = Hub.onFrame(frame)
        override fun onSent(act: Act) = Hub.onSent(act)
        override fun onReceived(atMs: Long) {
            Hub.store.lastMessageAt = atMs
        }

        override fun onState(state: State) {
            val text = when (state) {
                State.Connecting -> "Connecting…"
                is State.Connected -> "Connected to ${state.server}"
                is State.Offline -> "Offline (${state.reason}); retrying in ${TimeUnit.MILLISECONDS.toSeconds(state.retryInMs).coerceAtLeast(1)} s"
                State.Unpaired -> "Removed on the server: pair again"
                State.Stopped -> "Stopped"
            }
            Log.i(TAG, text)
            Hub.store.status = text
            if (state == State.Unpaired) {
                // Removed in Settings → Phone: forget the pairing and stop.
                Hub.unpair()
                Hub.store.status = text
                return
            }
            if (state != State.Stopped) getSystemService(NotificationManager::class.java).notify(NoteIds.SERVICE, statusNotification(text))
        }
    }

    private fun shutdown() {
        runCatching { connectivity.unregisterNetworkCallback(networkCallback) }
        client?.stop()
        if (Hub.client === client) Hub.client = null
        client = null
    }

    override fun onDestroy() {
        shutdown()
        super.onDestroy()
    }

    private fun statusNotification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, Channels.CONNECTED)
            .setSmallIcon(R.drawable.ic_note)
            .setColor(ContextCompat.getColor(this, R.color.notification_accent))
            .setContentTitle("job-finder")
            .setContentText(text)
            .setContentIntent(open)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    private fun deviceName() = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"

    private fun appVersion() = runCatching { packageManager.getPackageInfo(packageName, 0).versionName }.getOrNull() ?: "?"

    companion object {
        private const val TAG = "JobFinder"

        val http: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(0, TimeUnit.SECONDS) // The socket waits for frames indefinitely; PhoneClient watches for silence.
                .build()
        }

        fun start(context: Context) {
            runCatching { context.startForegroundService(Intent(context, ConnectionService::class.java)) }
                .onFailure { Log.w(TAG, "couldn't start the connection: $it") }
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, ConnectionService::class.java))
        }
    }
}
