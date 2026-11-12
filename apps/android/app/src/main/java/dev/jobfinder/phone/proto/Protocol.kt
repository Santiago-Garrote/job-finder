/*
 * The phone protocol (PLAN-phone.md, "The protocol"; packages/phone/src/protocol.ts is the
 * source of truth): JSON text frames over one WebSocket, each with `t` for its type. The
 * server sends complete notes; the app renders them and sends back, verbatim, whatever the
 * pressed action carries. Nothing here knows about job-finder.
 *
 * Plain Kotlin + org.json, no Android classes, so it runs in JVM tests.
 */
package dev.jobfinder.phone.proto

import org.json.JSONArray
import org.json.JSONObject

const val PROTOCOL_VERSION = 1

/** Where an action or a tap leads instead of sending. */
sealed interface Target {
    /** The note's bubble (step 3; until then the app falls back to the note's web link). */
    data object Bubble : Target
    data class Url(val url: String) : Target
}

data class Input(val placeholder: String, val choices: List<String> = emptyList())

data class NoteAction(
    val label: String,
    /** Opaque: sent back verbatim in `act.send`. Kept as canonical JSON text, so notes compare by content. */
    val send: String? = null,
    /** A reply box instead of a plain button; what you type goes in `act.value`. */
    val input: Input? = null,
    val open: Target? = null,
)

data class Note(
    val id: String,
    /** "needs-you" (high importance) or "news". */
    val channel: String,
    val title: String,
    val body: String,
    /** Up to 3, in order. */
    val actions: List<NoteAction> = emptyList(),
    /** The bubble page's path on the server ("/phone/bubble/question:7f3a"). */
    val bubble: String? = null,
    val tap: Target? = null,
    /** Shown under the body: "Sending…", "✅ Saved: Yes", an error. */
    val status: String? = null,
) {
    /** Where tapping the body leads: `tap`, else the bubble when there is one. */
    val tapTarget: Target?
        get() = tap ?: if (bubble != null) Target.Bubble else null

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("channel", channel)
        put("title", title)
        put("body", body)
        put("actions", JSONArray().apply { actions.forEach { put(it.toJson()) } })
        bubble?.let { put("bubble", JSONObject().put("href", it)) }
        tap?.let { put("tap", it.toJsonValue()) }
        status?.let { put("status", it) }
    }

    companion object {
        const val NEEDS_YOU = "needs-you"
        const val NEWS = "news"

        /** A note from the server; null when it has no id. */
        fun fromJson(o: JSONObject): Note? {
            val id = o.optString("id").takeIf { it.isNotEmpty() } ?: return null
            val actions = o.optJSONArray("actions")?.let { a ->
                (0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let(::actionFromJson) }
            } ?: emptyList()
            return Note(
                id = id,
                channel = if (o.optString("channel") == NEEDS_YOU) NEEDS_YOU else NEWS,
                title = o.optString("title"),
                body = o.optString("body"),
                actions = actions.take(3),
                bubble = o.optJSONObject("bubble")?.optString("href")?.takeIf { it.isNotEmpty() },
                tap = targetOf(o.opt("tap")),
                status = o.optString("status").takeIf { o.has("status") && !o.isNull("status") && it.isNotEmpty() },
            )
        }
    }
}

private fun Target.toJsonValue(): Any = when (this) {
    Target.Bubble -> "bubble"
    is Target.Url -> JSONObject().put("url", url)
}

private fun targetOf(v: Any?): Target? = when {
    v == "bubble" -> Target.Bubble
    v is JSONObject -> v.optString("url").takeIf { it.isNotEmpty() }?.let { Target.Url(it) }
    else -> null
}

private fun NoteAction.toJson(): JSONObject = JSONObject().apply {
    put("label", label)
    send?.let { put("send", JSONObject(it)) }
    input?.let { i ->
        put("input", JSONObject().apply {
            put("placeholder", i.placeholder)
            if (i.choices.isNotEmpty()) put("choices", JSONArray(i.choices))
        })
    }
    open?.let { put("open", it.toJsonValue()) }
}

private fun actionFromJson(o: JSONObject): NoteAction {
    val input = o.optJSONObject("input")?.let { i ->
        val choices = i.optJSONArray("choices")?.let { c -> (0 until c.length()).map { c.optString(it) }.filter { it.isNotEmpty() } }
        Input(i.optString("placeholder"), choices ?: emptyList())
    }
    return NoteAction(
        label = o.optString("label"),
        send = o.optJSONObject("send")?.let(::canonicalJson),
        input = input,
        open = targetOf(o.opt("open")),
    )
}

/** Server → phone. */
sealed interface ServerFrame {
    data class Hello(val v: Int, val server: String) : ServerFrame
    data class Sync(val notes: List<Note>) : ServerFrame
    data class Show(val note: Note) : ServerFrame
    data class Remove(val id: String) : ServerFrame
    data class Result(val ref: String, val ok: Boolean, val error: String?) : ServerFrame
    data object Ping : ServerFrame
}

object Frames {
    /** A frame from the server, or null when it isn't one this version understands. */
    fun parse(text: String): ServerFrame? {
        val o = try {
            JSONObject(text)
        } catch (_: Exception) {
            return null
        }
        return when (o.optString("t")) {
            "hello" -> ServerFrame.Hello(o.optInt("v"), o.optString("server"))
            "sync" -> o.optJSONArray("notes")?.let { a ->
                ServerFrame.Sync((0 until a.length()).mapNotNull { i -> a.optJSONObject(i)?.let(Note::fromJson) })
            }
            "show" -> o.optJSONObject("note")?.let(Note::fromJson)?.let { ServerFrame.Show(it) }
            "remove" -> o.optString("id").takeIf { it.isNotEmpty() }?.let { ServerFrame.Remove(it) }
            "result" -> o.optString("ref").takeIf { it.isNotEmpty() }?.let {
                ServerFrame.Result(it, o.optBoolean("ok"), o.optString("error").takeIf { e -> o.has("error") && e.isNotEmpty() })
            }
            "ping" -> ServerFrame.Ping
            else -> null
        }
    }

    fun hello(device: String, app: String): String =
        JSONObject().put("t", "hello").put("v", PROTOCOL_VERSION).put("device", device).put("app", app).toString()

    fun pong(): String = JSONObject().put("t", "pong").toString()

    /** `send` is an action's JSON as the server gave it; `value` is what was typed into its reply box. */
    fun act(ref: String, send: String, value: String?): String = JSONObject().apply {
        put("t", "act")
        put("ref", ref)
        put("send", JSONObject(send))
        if (value != null) put("value", value)
    }.toString()
}

/** JSON text with object keys sorted, so equal content gives equal text (org.json's key order varies). */
fun canonicalJson(v: Any?): String = StringBuilder().also { writeCanonical(it, v) }.toString()

private fun writeCanonical(sb: StringBuilder, v: Any?) {
    when (v) {
        null, JSONObject.NULL -> sb.append("null")
        is JSONObject -> {
            sb.append('{')
            v.keys().asSequence().sorted().forEachIndexed { i, k ->
                if (i > 0) sb.append(',')
                sb.append(JSONObject.quote(k)).append(':')
                writeCanonical(sb, v.opt(k))
            }
            sb.append('}')
        }
        is JSONArray -> {
            sb.append('[')
            for (i in 0 until v.length()) {
                if (i > 0) sb.append(',')
                writeCanonical(sb, v.opt(i))
            }
            sb.append(']')
        }
        is String -> sb.append(JSONObject.quote(v))
        is Boolean -> sb.append(v)
        is Number -> sb.append(JSONObject.numberToString(v))
        else -> sb.append(JSONObject.quote(v.toString()))
    }
}

/** An absolute URL for a link from the server; a relative one is taken against the server's address. */
fun resolveUrl(base: String, url: String): String = try {
    java.net.URI(normalizeBase(base) + "/").resolve(url.trim()).toString()
} catch (_: Exception) {
    url
}

/**
 * The web page an action's or a tap's target opens, or null for none. Bubbles come in
 * step 3 (BubbleActivity); until then a bubble falls back to the note's own link (`tap`).
 */
fun linkFor(note: Note, target: Target?): String? = when (target) {
    null -> null
    is Target.Url -> target.url
    Target.Bubble -> (note.tap as? Target.Url)?.url
}
