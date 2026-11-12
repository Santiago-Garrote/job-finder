package dev.jobfinder.phone

import dev.jobfinder.phone.proto.Bubbles
import dev.jobfinder.phone.proto.Destination
import dev.jobfinder.phone.proto.NoteBook
import dev.jobfinder.phone.proto.Post
import dev.jobfinder.phone.proto.destinationOf
import dev.jobfinder.phone.proto.originOf
import dev.jobfinder.phone.proto.sameOrigin
import dev.jobfinder.phone.proto.tokenCookie
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BubblesTest {
    private val notes = fixtureNotes()
    private fun note(id: String) = notes.first { it.id == id }

    @Test
    fun whichNotesGetABubble() {
        // As the server sends them: questions, confirm and test do; captcha (until phase 4) and news don't.
        assertEquals(
            listOf("question:7f3a", "question:9b1c", "confirm:app1", "test:t1"),
            notes.filter(Bubbles::wants).map { it.id },
        )
    }

    @Test
    fun tapsAndButtonsLeadToTheBubbleOrALink() {
        val q = note("question:7f3a")
        assertEquals(Destination.Bubble("question:7f3a", "/phone/bubble/question:7f3a"), destinationOf(q, q.tapTarget))
        val test = note("test:t1")
        assertEquals(Destination.Bubble("test:t1", "/phone/bubble/test:t1"), destinationOf(test, test.actions[2].open))
        val captcha = note("captcha:app2")
        assertEquals(Destination.Link("http://localhost:3000/applications/app2"), destinationOf(captcha, captcha.tapTarget))
        val news = note("news:n1")
        assertNull(destinationOf(news, news.actions[1].open))
    }

    @Test
    fun aShortcutPerNote() {
        assertEquals("note:question:7f3a", Bubbles.shortcutId("question:7f3a"))
        assertEquals("question:7f3a", Bubbles.noteOf(Bubbles.shortcutId("question:7f3a")))
        assertNull(Bubbles.noteOf("something-else"))
        assertNull(Bubbles.noteOf("note:"))
        val ids = notes.map { Bubbles.shortcutId(it.id) }
        assertEquals(ids.size, ids.toSet().size)
    }

    @Test
    fun theBubbleStaysOnTheServer() {
        assertEquals("http://localhost:3199", originOf("http://LOCALHOST:3199/phone/bubble/x"))
        assertEquals("https://home.ts.net", originOf("https://home.ts.net:443/phone"))
        assertEquals("http://h", originOf("http://h:80/"))
        assertNull(originOf("javascript:alert(1)"))
        assertNull(originOf("file:///etc/hosts"))
        assertNull(originOf("not a url"))
        assertTrue(sameOrigin("http://localhost:3199/phone/bubble/question:1", "http://localhost:3199/phone"))
        assertFalse(sameOrigin("http://localhost:3000/applications", "http://localhost:3199/phone"))
        assertFalse(sameOrigin("https://localhost:3199/x", "http://localhost:3199/phone"))
        assertFalse(sameOrigin("http://evil.example/phone", "http://localhost:3199/phone"))
        assertFalse(sameOrigin("javascript:alert(1)", "http://localhost:3199/phone"))
    }

    @Test
    fun theTokenCookieIsForTheServerAlone() {
        assertEquals(
            "http://localhost:3199/phone" to "jf_phone=t0k; Path=/phone; HttpOnly; SameSite=Strict",
            tokenCookie("http://localhost:3199/phone/", "t0k"),
        )
        assertEquals(
            "https://home.ts.net/phone" to "jf_phone=t0k; Path=/phone; HttpOnly; SameSite=Strict; Secure",
            tokenCookie("https://home.ts.net/phone", "t0k"),
        )
        assertEquals("http://h/", tokenCookie("http://h", "t")!!.first)
        assertNull(tokenCookie("ftp://h/phone", "t"))
    }

    @Test
    fun aNoteItsBubbleClosedStaysClosedUntilTheServerRemovesIt() {
        var now = 1_000L
        val book = NoteBook { now }
        book.sync(notes)
        val q = note("question:7f3a")
        val settled = q.copy(actions = emptyList(), status = "✅ Saved: Yes")
        // JobFinder.done(): gone at once.
        assertEquals(listOf("question:7f3a"), book.close(q.id).cancel)
        assertTrue(book.close(q.id).isEmpty())
        // The settled note arriving late over the phone's socket doesn't bring it back (or buzz).
        assertTrue(book.show(settled).isEmpty())
        assertTrue(book.sync(notes).post.none { it.note.id == q.id })
        // The server's remove ends it; the same id can come back later as a new note.
        assertTrue(book.remove(q.id).isEmpty())
        assertEquals(listOf(Post(q, alert = true)), book.show(q).post)
    }

    @Test
    fun aClosedNoteComesBackIfTheServerStillHasItAMinuteLater() {
        var now = 0L
        val book = NoteBook { now }
        book.sync(notes)
        val q = note("question:7f3a")
        book.close(q.id)
        now += NoteBook.CLOSED_MS - 1
        assertTrue(book.show(q).isEmpty())
        now += 2
        assertEquals(listOf(Post(q, alert = true)), book.show(q).post)
    }

    @Test
    fun aSyncWithoutItEndsTheWait() {
        var now = 0L
        val book = NoteBook { now }
        book.sync(notes)
        val q = note("question:7f3a")
        book.close(q.id)
        book.sync(notes.filter { it.id != q.id })
        // Asked again soon after: a new note, shown.
        assertEquals(listOf(Post(q, alert = true)), book.show(q).post)
    }
}
