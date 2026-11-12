/*
 * Bubbles (PLAN-phone.md, step 3): which notes get one, where a tap or an action leads, and
 * what BubbleActivity's WebView may load and send its token to. Plain Kotlin, for JVM tests.
 */
package dev.jobfinder.phone.proto

import java.net.URI

/** Where a tap or an action leads. */
sealed interface Destination {
    /** The note's bubble page: BubbleActivity (in a bubble, or full screen when bubbles are off). */
    data class Bubble(val noteId: String, val href: String) : Destination

    /** A web page, in the phone's browser. */
    data class Link(val url: String) : Destination
}

/**
 * Where an action's or a tap's target leads, or null for nowhere. A bubble target on a note
 * without a bubble falls back to the note's own link (`tap`), as v1 did.
 */
fun destinationOf(note: Note, target: Target?): Destination? = when (target) {
    null -> null
    is Target.Url -> Destination.Link(target.url)
    Target.Bubble -> note.bubble?.let { Destination.Bubble(note.id, it) } ?: (note.tap as? Target.Url)?.let { Destination.Link(it.url) }
}

object Bubbles {
    /** The cookie the server's bubble routes read the device token from. */
    const val COOKIE = "jf_phone"

    /** A note with a bubble page gets a conversation shortcut and BubbleMetadata. */
    fun wants(note: Note): Boolean = note.bubble != null

    /** The long-lived dynamic shortcut a note's notification is tied to (one per note, removed with it). */
    fun shortcutId(noteId: String): String = "note:$noteId"

    /** The note a shortcut is for; null for shortcuts that aren't notes'. */
    fun noteOf(shortcutId: String): String? = shortcutId.removePrefix("note:").takeIf { shortcutId.startsWith("note:") && it.isNotEmpty() }
}

/** `scheme://host[:port]`, lowercased, default ports dropped; null when it isn't an http(s) URL. */
fun originOf(url: String): String? = try {
    val u = URI(url.trim())
    val scheme = u.scheme?.lowercase()
    val host = u.host?.lowercase()
    if ((scheme != "http" && scheme != "https") || host.isNullOrEmpty()) {
        null
    } else {
        val port = u.port.takeIf { it != -1 && !(scheme == "http" && it == 80) && !(scheme == "https" && it == 443) }
        "$scheme://$host${port?.let { ":$it" } ?: ""}"
    }
} catch (_: Exception) {
    null
}

/** Whether a page the bubble navigates to is the server's (it stays in the bubble) or not (the browser opens it). */
fun sameOrigin(url: String, base: String): Boolean = originOf(url).let { it != null && it == originOf(base) }

/**
 * The cookie the WebView sends to the server with the bubble's page and socket: host-only
 * (no Domain), for the server's path, HttpOnly so the page's scripts never see it.
 * First the URL to set it for, then the cookie.
 */
fun tokenCookie(base: String, token: String): Pair<String, String>? {
    val origin = originOf(base) ?: return null
    val path = try {
        URI(normalizeBase(base)).path.orEmpty().ifEmpty { "/" }
    } catch (_: Exception) {
        "/"
    }
    val secure = if (origin.startsWith("https://")) "; Secure" else ""
    return "$origin$path" to "${Bubbles.COOKIE}=$token; Path=$path; HttpOnly; SameSite=Strict$secure"
}
