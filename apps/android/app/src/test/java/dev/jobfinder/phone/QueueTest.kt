package dev.jobfinder.phone

import dev.jobfinder.phone.proto.Act
import dev.jobfinder.phone.proto.ActionQueue
import dev.jobfinder.phone.proto.Backoff
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Test

class QueueTest {
    private fun act(ref: String) = Act(ref, "question:1", """{"do":"answer"}""", if (ref == "b") "typed" else null)

    @Test
    fun sendsInOrderAndKeepsWhatCouldNotGo() {
        var saved = 0
        val q = ActionQueue { saved++ }
        q.add(act("a"))
        q.add(act("b"))
        q.add(act("c"))
        assertEquals(3, saved)

        // The socket takes two, then goes away.
        var room = 2
        val sent = q.drain { room-- > 0 }
        assertEquals(listOf("a", "b"), sent.map { it.ref })
        assertEquals(listOf("c"), q.snapshot().map { it.ref })
        assertEquals(4, saved)

        // Nothing goes while offline.
        assertEquals(emptyList<Act>(), q.drain { false })
        assertEquals(4, saved)

        assertEquals(listOf("c"), q.drain { true }.map { it.ref })
        assertEquals(0, q.size)
    }

    @Test
    fun keptAcrossRestarts() {
        val q = ActionQueue()
        q.add(act("a"))
        q.add(act("b"))
        val back = ActionQueue.parse(JSONArray(q.toJson().toString()))
        assertEquals(q.snapshot(), back)
        assertEquals("typed", back[1].value)
        assertEquals(null, back[0].value)
    }

    @Test
    fun backoffDoublesFromOneSecondToAMinute() {
        val b = Backoff()
        assertEquals(listOf(1_000L, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000), (1..8).map { b.next() })
        b.reset()
        assertEquals(1_000L, b.next())
    }
}
