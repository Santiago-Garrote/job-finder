package dev.jobfinder.phone.proto

import org.json.JSONArray
import org.json.JSONObject

/** The notification id for a note: a stable hash of its id (FNV-1a), never one the app keeps for itself. */
object NoteIds {
    /** The "Connected" notification of the foreground service. */
    const val SERVICE = 1

    fun notificationId(noteId: String): Int {
        var h = 0x811c9dc5.toInt()
        for (b in noteId.toByteArray(Charsets.UTF_8)) {
            h = h xor (b.toInt() and 0xff)
            h *= 0x01000193
        }
        return if (h == SERVICE || h == 0) h + 2 else h
    }
}

/** A notification to post: `alert` is false for one already on the phone (updated silently, no buzz). */
data class Post(val note: Note, val alert: Boolean)

data class Changes(val post: List<Post> = emptyList(), val cancel: List<String> = emptyList()) {
    operator fun plus(o: Changes) = Changes(post + o.post, cancel + o.cancel)
    fun isEmpty() = post.isEmpty() && cancel.isEmpty()
}

/**
 * What the phone shows, kept in step with the server: which notes it has already shown
 * (so a `sync` after a reconnect adds and removes only what changed and never re-buzzes),
 * and the notes you've just acted on, shown as "Sending…" until the server answers.
 *
 * Not thread-safe: the caller serialises (Hub).
 */
class NoteBook(private val clock: () -> Long = System::currentTimeMillis) {
    /** In the server's order. */
    private val notes = LinkedHashMap<String, Note>()

    /**
     * Notes closed here because their bubble said they're done, with when: the server's
     * `remove` is on its way over the other socket, and a `show` of the settled note that
     * arrives after the bubble's answer mustn't bring it back (and buzz).
     */
    private val closed = HashMap<String, Long>()

    /** An action sent or waiting for a connection: the note as the server last had it, to put back on error. */
    private data class Pending(val ref: String, val original: Note)

    private val pending = HashMap<String, Pending>()

    val current: List<Note> get() = notes.values.toList()
    fun note(id: String): Note? = notes[id]

    /** The full set from the server: shows the new ones, updates changed ones silently, removes the rest. */
    fun sync(list: List<Note>): Changes {
        val ids = list.map { it.id }.toSet()
        // Gone on the server too: nothing left to wait for.
        closed.keys.retainAll(ids)
        val gone = notes.keys.filter { it !in ids }
        gone.forEach { notes.remove(it); pending.remove(it) }
        val posts = list.mapNotNull { incoming(it) }
        // Keep the server's order.
        val ordered = list.mapNotNull { n -> notes[n.id]?.let { n.id to it } }
        notes.clear()
        ordered.forEach { (id, n) -> notes[id] = n }
        return Changes(posts, gone)
    }

    fun show(note: Note): Changes = Changes(listOfNotNull(incoming(note)))

    fun remove(id: String): Changes {
        pending.remove(id)
        closed.remove(id)
        return if (notes.remove(id) != null) Changes(cancel = listOf(id)) else Changes()
    }

    /**
     * Its bubble said it's done (`JobFinder.done()`): gone at once, and kept gone until the
     * server's `remove` arrives (or a minute passes, should it never come).
     */
    fun close(id: String): Changes {
        if (notes[id] == null) return Changes()
        pending.remove(id)
        notes.remove(id)
        closed[id] = clock()
        return Changes(cancel = listOf(id))
    }

    private fun incoming(note: Note): Post? {
        val closedAt = closed[note.id]
        if (closedAt != null) {
            if (clock() - closedAt < CLOSED_MS) return null
            closed.remove(note.id)
        }
        val p = pending[note.id]
        val before = notes[note.id]
        if (p != null) {
            // Unchanged on the server: the action hasn't been answered yet; keep "Sending…".
            if (p.original == note) return null
            pending.remove(note.id)
        }
        if (before == note) return null
        notes[note.id] = note
        return Post(note, alert = before == null)
    }

    /**
     * You pressed an action on note `id` (reference `ref`): it shows `status` with no
     * controls until the server answers. Null when the note is gone.
     */
    fun act(id: String, ref: String, status: String): Changes {
        val now = notes[id] ?: return Changes()
        val original = pending[id]?.original ?: now
        pending[id] = Pending(ref, original)
        return setLocal(id, now.copy(actions = emptyList(), status = status))
    }

    /** "Waiting for connection…" becomes "Sending…" once it's on its way. */
    fun sending(ref: String, status: String): Changes {
        val id = pending.entries.firstOrNull { it.value.ref == ref }?.key ?: return Changes()
        val now = notes[id] ?: return Changes()
        return setLocal(id, now.copy(status = status))
    }

    /** The server settled an action. On error the note gets its controls back, with the error under it. */
    fun result(ref: String, ok: Boolean, error: String?): Changes {
        val id = pending.entries.firstOrNull { it.value.ref == ref }?.key ?: return Changes()
        if (ok) return Changes() // The settled note follows as a `show`.
        val p = pending.remove(id)!!
        return setLocal(id, p.original.copy(status = error ?: "That didn't work"))
    }

    private fun setLocal(id: String, note: Note): Changes {
        if (notes[id] == note) return Changes()
        notes[id] = note
        return Changes(listOf(Post(note, alert = false)))
    }

    /** Forget everything (unpaired). */
    fun clear(): Changes {
        val ids = notes.keys.toList()
        notes.clear()
        pending.clear()
        closed.clear()
        return Changes(cancel = ids)
    }

    fun toJson(): JSONObject = JSONObject().apply {
        put("notes", JSONArray().apply { notes.values.forEach { put(it.toJson()) } })
        put("pending", JSONObject().apply {
            pending.forEach { (id, p) -> put(id, JSONObject().put("ref", p.ref).put("original", p.original.toJson())) }
        })
    }

    companion object {
        /** How long a note closed by its bubble stays closed without the server's `remove`. */
        const val CLOSED_MS = 60_000L

        fun fromJson(o: JSONObject?): NoteBook {
            val book = NoteBook()
            if (o == null) return book
            o.optJSONArray("notes")?.let { a ->
                for (i in 0 until a.length()) a.optJSONObject(i)?.let(Note::fromJson)?.let { book.notes[it.id] = it }
            }
            o.optJSONObject("pending")?.let { p ->
                for (id in p.keys()) {
                    val e = p.optJSONObject(id) ?: continue
                    val original = e.optJSONObject("original")?.let(Note::fromJson) ?: continue
                    book.pending[id] = Pending(e.optString("ref"), original)
                }
            }
            return book
        }
    }
}
