package dev.jobfinder.phone.proto

import org.json.JSONArray
import org.json.JSONObject

/** A pressed action on its way to the server. */
data class Act(val ref: String, val noteId: String, val send: String, val value: String?) {
    fun frame(): String = Frames.act(ref, send, value)

    fun toJson(): JSONObject = JSONObject().apply {
        put("ref", ref)
        put("note", noteId)
        put("send", send)
        if (value != null) put("value", value)
    }

    companion object {
        fun fromJson(o: JSONObject): Act? {
            val ref = o.optString("ref").takeIf { it.isNotEmpty() } ?: return null
            val send = o.optString("send").takeIf { it.isNotEmpty() } ?: return null
            return Act(ref, o.optString("note"), send, if (o.has("value")) o.optString("value") else null)
        }
    }
}

/**
 * Actions waiting for a connection, sent in the order you pressed them once there is one.
 * Thread-safe; `onChange` lets the owner persist it.
 */
class ActionQueue(initial: List<Act> = emptyList(), private val onChange: (ActionQueue) -> Unit = {}) {
    private val items = ArrayDeque(initial)

    @get:Synchronized
    val size: Int get() = items.size

    @Synchronized
    fun snapshot(): List<Act> = items.toList()

    fun add(act: Act) {
        synchronized(this) { items.addLast(act) }
        onChange(this)
    }

    /**
     * Hands each waiting action to `send` in order, dropping the ones it took; stops at the
     * first it couldn't (the socket went away), which stays first in line. Returns the sent ones.
     */
    fun drain(send: (Act) -> Boolean): List<Act> {
        val sent = mutableListOf<Act>()
        synchronized(this) {
            while (items.isNotEmpty()) {
                val next = items.first()
                if (!send(next)) break
                items.removeFirst()
                sent += next
            }
        }
        if (sent.isNotEmpty()) onChange(this)
        return sent
    }

    fun clear() {
        synchronized(this) { items.clear() }
        onChange(this)
    }

    fun toJson(): JSONArray = JSONArray().apply { snapshot().forEach { put(it.toJson()) } }

    companion object {
        fun parse(a: JSONArray?): List<Act> =
            if (a == null) emptyList() else (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let(Act::fromJson) }
    }
}

/** Reconnect delays: 1 s, doubling, at most 60 s; back to 1 s once the server answered. */
class Backoff(private val firstMs: Long = 1_000, private val maxMs: Long = 60_000) {
    private var attempt = 0

    fun next(): Long {
        val ms = (firstMs shl minOf(attempt, 30)).coerceAtMost(maxMs)
        attempt++
        return ms
    }

    fun reset() {
        attempt = 0
    }
}
