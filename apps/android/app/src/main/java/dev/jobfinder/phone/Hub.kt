package dev.jobfinder.phone

import android.content.Context
import dev.jobfinder.phone.proto.Act
import dev.jobfinder.phone.proto.ActionQueue
import dev.jobfinder.phone.proto.Changes
import dev.jobfinder.phone.proto.NoteBook
import dev.jobfinder.phone.proto.PhoneClient
import dev.jobfinder.phone.proto.ServerFrame
import java.util.UUID

/**
 * The app's one piece of shared state, for the service, the action receiver and the
 * screens: the notes as shown, the actions waiting to be sent, and the connection (set
 * while ConnectionService runs). Every change to the notes goes through here, so the
 * notifications and what's saved always match.
 */
object Hub {
    const val SENDING = "Sending…"
    const val WAITING = "Waiting for connection…"

    private lateinit var app: Context
    lateinit var store: Store
        private set
    private lateinit var book: NoteBook
    lateinit var queue: ActionQueue
        private set
    private lateinit var renderer: NoteRenderer

    @Volatile
    var client: PhoneClient? = null

    fun init(context: Context) {
        app = context.applicationContext
        store = Store(app)
        book = store.loadBook()
        queue = ActionQueue(store.loadQueue()) { store.saveQueue(it) }
        renderer = NoteRenderer(app)
    }

    @Synchronized
    fun notes() = book.current

    @Synchronized
    fun onFrame(frame: ServerFrame) = apply(
        when (frame) {
            is ServerFrame.Sync -> book.sync(frame.notes)
            is ServerFrame.Show -> book.show(frame.note)
            is ServerFrame.Remove -> book.remove(frame.id)
            is ServerFrame.Result -> book.result(frame.ref, frame.ok, frame.error)
            else -> Changes()
        },
    )

    /** You pressed an action: the note says so at once, and the action goes out now or once connected. */
    fun act(noteId: String, send: String, value: String?) {
        val ref = UUID.randomUUID().toString().take(12)
        val client = client
        synchronized(this) {
            apply(book.act(noteId, ref, if (client?.isReady == true) SENDING else WAITING))
            queue.add(Act(ref, noteId, send, value))
        }
        if (client != null) client.flush() else ConnectionService.start(app)
    }

    @Synchronized
    fun onSent(act: Act) = apply(book.sending(act.ref, SENDING))

    /** Its bubble said the note is done (`JobFinder.done()`): its notification goes now, ahead of the server's `remove`. */
    @Synchronized
    fun close(noteId: String) = apply(book.close(noteId))

    private val removedListeners = java.util.concurrent.CopyOnWriteArraySet<(String) -> Unit>()

    /** Told of every note that goes (on a binder or socket thread): an open bubble closes with its note. */
    fun onRemoved(listener: (String) -> Unit) = removedListeners.add(listener)

    fun offRemoved(listener: (String) -> Unit) = removedListeners.remove(listener)

    /** Redraw every note (after the notification permission was granted, or the app started). */
    @Synchronized
    fun redraw() = renderer.apply(Changes(book.current.map { dev.jobfinder.phone.proto.Post(it, alert = false) }))

    /** Forget the server: stop, clear the notes and the token. */
    fun unpair() {
        client?.stop()
        client = null
        synchronized(this) {
            apply(book.clear())
            queue.clear()
            store.clear()
        }
        ConnectionService.stop(app)
        // The bubbles' token cookie goes with the pairing.
        runCatching { android.webkit.CookieManager.getInstance().removeAllCookies(null) }
    }

    private fun apply(changes: Changes) {
        if (changes.isEmpty()) return
        renderer.apply(changes)
        store.saveBook(book)
        for (id in changes.cancel) removedListeners.forEach { it(id) }
    }
}
