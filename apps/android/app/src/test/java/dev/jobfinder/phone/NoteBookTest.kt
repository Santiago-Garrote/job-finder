package dev.jobfinder.phone

import dev.jobfinder.phone.proto.Changes
import dev.jobfinder.phone.proto.Frames
import dev.jobfinder.phone.proto.NoteBook
import dev.jobfinder.phone.proto.Post
import dev.jobfinder.phone.proto.ServerFrame
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteBookTest {
    private val notes = fixtureNotes()
    private val q = notes[0]
    private val settled = (Frames.parse(fixtureFrames()[3]) as ServerFrame.Show).note

    @Test
    fun aFirstSyncShowsEverythingWithAlerts() {
        val book = NoteBook()
        val c = book.sync(notes)
        assertEquals(notes.map { Post(it, alert = true) }, c.post)
        assertEquals(emptyList<String>(), c.cancel)
        assertEquals(notes, book.current)
    }

    @Test
    fun aReconnectSyncNeverReBuzzes() {
        val book = NoteBook()
        book.sync(notes)
        // The same set again: nothing to do.
        assertTrue(book.sync(notes).isEmpty())
        // One changed, one gone, one new: the change is silent, the new one alerts.
        val changed = notes[1].copy(body = "asked twice")
        val fresh = q.copy(id = "question:new")
        val c = book.sync(listOf(q, changed, fresh) + notes.drop(3))
        assertEquals(listOf(Post(changed, alert = false), Post(fresh, alert = true)), c.post)
        assertEquals(listOf("confirm:app1"), c.cancel)
        assertEquals(listOf(q.id, changed.id, fresh.id) + notes.drop(3).map { it.id }, book.current.map { it.id })
    }

    @Test
    fun showAndRemove() {
        val book = NoteBook()
        assertEquals(Changes(listOf(Post(q, true))), book.show(q))
        assertTrue(book.show(q).isEmpty())
        assertEquals(Changes(listOf(Post(settled, false))), book.show(settled))
        assertEquals(Changes(cancel = listOf(q.id)), book.remove(q.id))
        assertTrue(book.remove(q.id).isEmpty())
    }

    @Test
    fun anActionShowsSendingThenTheServersAnswer() {
        val book = NoteBook()
        book.sync(notes)
        val c = book.act(q.id, "r81", "Sending…")
        assertEquals(Changes(listOf(Post(q.copy(actions = emptyList(), status = "Sending…"), false))), c)
        // A sync before the answer (the server still has it as it was): keeps "Sending…".
        assertTrue(book.sync(notes).isEmpty())
        assertTrue(book.result("r81", true, null).isEmpty())
        assertEquals(Changes(listOf(Post(settled, false))), book.show(settled))
        assertEquals(Changes(cancel = listOf(q.id)), book.remove(q.id))
    }

    @Test
    fun waitingForConnectionThenSending() {
        val book = NoteBook()
        book.sync(notes)
        book.act(q.id, "r1", "Waiting for connection…")
        assertEquals("Sending…", book.sending("r1", "Sending…").post.single().note.status)
        assertTrue(book.sending("unknown", "Sending…").isEmpty())
    }

    @Test
    fun anErrorGivesTheControlsBack() {
        val book = NoteBook()
        book.sync(notes)
        book.act(q.id, "r82", "Sending…")
        val c = book.result("r82", false, "Write an answer first.")
        assertEquals(Changes(listOf(Post(q.copy(status = "Write an answer first."), false))), c)
        // Settled: a later sync with the server's note clears the error silently.
        assertEquals(Changes(listOf(Post(q, false))), book.sync(notes).let { Changes(it.post) })
    }

    @Test
    fun keptAcrossRestarts() {
        val book = NoteBook()
        book.sync(notes)
        book.act(q.id, "r1", "Sending…")
        val back = NoteBook.fromJson(org.json.JSONObject(book.toJson().toString()))
        assertEquals(book.current, back.current)
        // Still knows what it showed (no re-buzz) and what's pending.
        assertTrue(back.sync(notes).isEmpty())
        assertEquals(q.copy(status = "Oops"), back.result("r1", false, "Oops").post.single().note)
    }

    @Test
    fun clearCancelsEverything() {
        val book = NoteBook()
        book.sync(notes)
        assertEquals(notes.map { it.id }, book.clear().cancel)
        assertEquals(emptyList<Any>(), book.current)
    }
}
