package dev.jobfinder.phone

import dev.jobfinder.phone.proto.Destination
import dev.jobfinder.phone.proto.Frames
import dev.jobfinder.phone.proto.Input
import dev.jobfinder.phone.proto.Note
import dev.jobfinder.phone.proto.NoteIds
import dev.jobfinder.phone.proto.ServerFrame
import dev.jobfinder.phone.proto.Target
import dev.jobfinder.phone.proto.destinationOf
import dev.jobfinder.phone.proto.resolveUrl
import dev.jobfinder.phone.proto.socketUrl
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Frames as packages/phone emits them (frames.json is its real output; see the README to regenerate it). */
fun fixtureFrames(): List<String> {
    val text = ProtocolTest::class.java.getResource("/frames.json")!!.readText()
    val a = JSONArray(text)
    return (0 until a.length()).map { a.getJSONObject(it).toString() }
}

fun fixtureNotes(): List<Note> = (Frames.parse(fixtureFrames()[1]) as ServerFrame.Sync).notes

class ProtocolTest {
    @Test
    fun parsesEveryFrameTheServerSends() {
        val frames = fixtureFrames().map { Frames.parse(it) }
        assertEquals(ServerFrame.Hello(1, "homebox"), frames[0])
        assertTrue(frames[1] is ServerFrame.Sync)
        assertEquals(ServerFrame.Result("r81", true, null), frames[2])
        assertEquals("question:7f3a", (frames[3] as ServerFrame.Show).note.id)
        assertEquals(ServerFrame.Result("r82", false, "Write an answer first."), frames[4])
        assertEquals(ServerFrame.Remove("question:7f3a"), frames[5])
        assertEquals(ServerFrame.Ping, frames[6])
    }

    @Test
    fun aQuestionWithTwoChoices() {
        val q = fixtureNotes()[0]
        assertEquals("question:7f3a", q.id)
        assertEquals(Note.NEEDS_YOU, q.channel)
        assertEquals("Acme: Are you willing to relocate?", q.title)
        assertEquals(listOf("Yes", "No", "Other…"), q.actions.map { it.label })
        assertEquals("""{"do":"answer","note":"question:7f3a","question":"7f3a","value":"Yes"}""", q.actions[0].send)
        assertNull(q.actions[0].input)
        assertEquals(Input("Your answer"), q.actions[2].input)
        assertEquals(Target.Bubble, q.tap)
        assertEquals("/phone/bubble/question:7f3a", q.bubble)
        assertNull(q.status)
    }

    @Test
    fun aReplyBoxWithChoicesAndLinks() {
        val notes = fixtureNotes()
        assertEquals(listOf("UTC", "UTC+1", "UTC+2", "UTC-3"), notes[1].actions[0].input!!.choices)
        val captcha = notes.first { it.id == "captcha:app2" }
        assertEquals(Target.Url("http://localhost:3000/applications/app2"), captcha.actions[1].open)
        assertNull(captcha.actions[1].send)
        val news = notes.first { it.id == "news:n1" }
        assertEquals(Note.NEWS, news.channel)
    }

    @Test
    fun theSettledNote() {
        val n = (Frames.parse(fixtureFrames()[3]) as ServerFrame.Show).note
        assertEquals(emptyList<Any>(), n.actions)
        assertEquals("✅ Saved: Yes · 2 applications starting again", n.status)
    }

    @Test
    fun bubblesAndTheirFallback() {
        // The plan's shape (step 1 sends no bubbles yet): tap defaults to the bubble.
        val n = Note.fromJson(
            JSONObject(
                """{"id":"question:1","channel":"needs-you","title":"t","body":"b","bubble":{"href":"/phone/bubble/question:1"},
                "actions":[{"label":"Solve now","open":"bubble"},{"label":"a"},{"label":"b"},{"label":"c"}]}""",
            ),
        )!!
        assertEquals("/phone/bubble/question:1", n.bubble)
        assertEquals(Target.Bubble, n.tapTarget)
        assertEquals(Target.Bubble, n.actions[0].open)
        assertEquals(3, n.actions.size)
        assertEquals(Destination.Bubble("question:1", "/phone/bubble/question:1"), destinationOf(n, n.tapTarget))
        assertEquals(Destination.Bubble("question:1", "/phone/bubble/question:1"), destinationOf(n, n.actions[0].open))
        assertNull(destinationOf(n, n.actions[1].open))
        // A bubble target on a note without a bubble: its own link, or nowhere.
        val noBubble = n.copy(bubble = null)
        assertNull(destinationOf(noBubble, Target.Bubble))
        assertEquals(Destination.Link("http://jf/applications"), destinationOf(noBubble.copy(tap = Target.Url("http://jf/applications")), Target.Bubble))
        assertEquals(Destination.Link("http://x"), destinationOf(n, Target.Url("http://x")))
    }

    @Test
    fun unknownOrBrokenFramesAreIgnored() {
        assertNull(Frames.parse("not json"))
        assertNull(Frames.parse("""{"t":"launch"}"""))
        assertNull(Frames.parse("""{"t":"show","note":{"title":"no id"}}"""))
        assertNull(Frames.parse("""{"t":"remove"}"""))
    }

    @Test
    fun aNoteSurvivesBeingSavedAndRead() {
        for (n in fixtureNotes()) assertEquals(n, Note.fromJson(JSONObject(n.toJson().toString())))
    }

    @Test
    fun notesCompareByContentWhateverTheKeyOrder() {
        val a = Note.fromJson(JSONObject("""{"id":"x","channel":"news","title":"t","body":"b","actions":[{"label":"l","send":{"a":1,"b":"2"}}]}"""))
        val b = Note.fromJson(JSONObject("""{"body":"b","actions":[{"send":{"b":"2","a":1},"label":"l"}],"title":"t","channel":"news","id":"x"}"""))
        assertEquals(a, b)
    }

    @Test
    fun framesThePhoneSends() {
        val send = fixtureNotes()[0].actions[2].send!!
        val act = JSONObject(Frames.act("r1", send, "Only for remote"))
        assertEquals("act", act.getString("t"))
        assertEquals("r1", act.getString("ref"))
        assertEquals("Only for remote", act.getString("value"))
        assertEquals("question:7f3a", act.getJSONObject("send").getString("note"))
        assertTrue(!JSONObject(Frames.act("r2", send, null)).has("value"))
        val hello = JSONObject(Frames.hello("Pixel", "0.1.0"))
        assertEquals(1, hello.getInt("v"))
        assertEquals("""{"t":"pong"}""", Frames.pong())
    }

    @Test
    fun notificationIdsAreStable() {
        // Fixed values (FNV-1a 32-bit, checked against an independent implementation): a change here
        // would duplicate every note already on a phone after an update.
        assertEquals(NoteIds.notificationId("question:7f3a"), NoteIds.notificationId("question:7f3a"))
        assertEquals(-56_125_904, NoteIds.notificationId("question:7f3a"))
        assertEquals(-1_291_716_431, NoteIds.notificationId("confirm:app1"))
        val ids = fixtureNotes().map { NoteIds.notificationId(it.id) }
        assertEquals(ids.size, ids.toSet().size)
        ids.forEach { assertNotEquals(NoteIds.SERVICE, it) }
    }

    @Test
    fun urls() {
        assertEquals("ws://127.0.0.1:3199/phone/ws", socketUrl("http://127.0.0.1:3199/phone/"))
        assertEquals("wss://home.ts.net/phone/ws", socketUrl("https://home.ts.net/phone"))
        assertEquals("https://home.ts.net/applications/1", resolveUrl("https://home.ts.net/phone", "/applications/1"))
        assertEquals("http://jf.local/x", resolveUrl("https://home.ts.net/phone", "http://jf.local/x"))
    }
}
