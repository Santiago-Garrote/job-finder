package dev.jobfinder.phone

import dev.jobfinder.phone.proto.Act
import dev.jobfinder.phone.proto.ActionQueue
import dev.jobfinder.phone.proto.Frames
import dev.jobfinder.phone.proto.Note
import dev.jobfinder.phone.proto.PhoneClient
import dev.jobfinder.phone.proto.PhoneClient.State
import dev.jobfinder.phone.proto.ServerFrame
import dev.jobfinder.phone.proto.pair
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * The app's protocol client against a real phone server (packages/phone), when pointed at one:
 *
 *   PHONE_IT_URL=http://127.0.0.1:3199/phone PHONE_IT_CODE=<a fresh pairing code> gradle test
 *
 * The server must have a test note (Settings → Phone → Send test) and nothing else that
 * matters. Skipped otherwise.
 */
class PhoneServerIT {
    private val base = System.getenv("PHONE_IT_URL").orEmpty()
    private val code = System.getenv("PHONE_IT_CODE").orEmpty()

    private val events = LinkedBlockingQueue<Any>()

    private fun <T> next(what: String, match: (Any) -> T?): T {
        val deadline = System.currentTimeMillis() + 15_000
        while (true) {
            val left = deadline - System.currentTimeMillis()
            val e = events.poll(left.coerceAtLeast(0), TimeUnit.MILLISECONDS) ?: throw AssertionError("no $what")
            match(e)?.let { return it }
        }
    }

    @Test
    fun pairsSyncsAndActs() {
        assumeTrue("PHONE_IT_URL and PHONE_IT_CODE not set", base.isNotEmpty() && code.isNotEmpty())
        val http = OkHttpClient()
        val paired = pair(http, base, code, "JVM integration test")
        assertTrue(paired.token.isNotEmpty())

        val queue = ActionQueue()
        val client = PhoneClient(http, base, paired.token, Frames.hello("JVM", "test"), queue, object : PhoneClient.Listener {
            override fun onFrame(frame: ServerFrame) {
                events.add(frame)
            }

            override fun onState(state: State) {
                events.add(state)
            }

            override fun onSent(act: Act) {
                events.add(act)
            }
        })
        client.start()
        assertEquals("scratch", next("connected") { (it as? State.Connected)?.server })
        val notes: List<Note> = next("sync") { (it as? ServerFrame.Sync)?.notes }
        val test = notes.first { it.id.startsWith("test:") }

        // A reply into the test note's box comes back as its status.
        val reply = test.actions.first { it.input != null }
        queue.add(Act("r1", test.id, reply.send!!, "hello from the JVM"))
        client.flush()
        assertEquals("r1", next("sent") { (it as? Act)?.ref })
        assertEquals(ServerFrame.Result("r1", true, null), next("result") { it as? ServerFrame.Result })
        val shown = next("show") { (it as? ServerFrame.Show)?.note?.takeIf { n -> n.id == test.id } }
        assertEquals("You said: hello from the JVM", shown.status)

        // "Got it" removes it.
        queue.add(Act("r2", test.id, shown.actions.first { it.label == "Got it" }.send!!, null))
        client.flush()
        assertEquals(ServerFrame.Result("r2", true, null), next("result") { it as? ServerFrame.Result })
        assertEquals(ServerFrame.Remove(test.id), next("remove") { it as? ServerFrame.Remove })

        // A fresh connection gets the same set back, minus the dismissed note.
        client.reconnectNow(fresh = true)
        next("connected again") { it as? State.Connected }
        val again = next("sync") { (it as? ServerFrame.Sync)?.notes }
        assertTrue(again.none { it.id == test.id })

        // The server goes away for a while (PHONE_IT_RESTART, a command that does that): offline,
        // retrying with backoff, then back in step on its own. An action pressed meanwhile waits.
        val restart = System.getenv("PHONE_IT_RESTART").orEmpty()
        if (restart.isNotEmpty()) {
            ProcessBuilder("sh", "-c", restart).inheritIO().start().waitFor()
            next("offline") { it as? State.Offline }
            queue.add(Act("r3", "question:none", """{"do":"dismiss","note":"news:none","news":"00000000-0000-0000-0000-000000000000"}""", null))
            client.flush()
            assertEquals(1, queue.size)
            next("connected after the restart") { it as? State.Connected }
            next("sync after the restart") { it as? ServerFrame.Sync }
            assertEquals("r3", next("queued act sent") { (it as? Act)?.ref })
            next("its result") { (it as? ServerFrame.Result)?.takeIf { r -> r.ref == "r3" } }
            assertEquals(0, queue.size)
        }

        // Removed on the server (PHONE_IT_UNPAIR, a command that does it): close 4001, and it stops.
        val unpair = System.getenv("PHONE_IT_UNPAIR").orEmpty()
        if (unpair.isNotEmpty()) {
            ProcessBuilder("sh", "-c", unpair).inheritIO().start().waitFor()
            next("unpaired") { if (it == State.Unpaired) it else null }
        }
        client.stop()
    }
}
