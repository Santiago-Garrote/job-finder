package dev.jobfinder.phone

import android.content.Context
import androidx.core.content.edit
import dev.jobfinder.phone.proto.Act
import dev.jobfinder.phone.proto.ActionQueue
import dev.jobfinder.phone.proto.NoteBook
import org.json.JSONArray
import org.json.JSONObject

/** What the app keeps: the pairing (token included) and its notes, in private SharedPreferences. */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("phone", Context.MODE_PRIVATE)

    /** `<PHONE_URL>`, ending in /phone. */
    val url: String? get() = prefs.getString("url", null)
    val token: String? get() = prefs.getString("token", null)
    val serverName: String? get() = prefs.getString("server", null)
    val paired: Boolean get() = url != null && token != null

    fun savePairing(url: String, token: String, server: String) = prefs.edit {
        putString("url", url)
        putString("token", token)
        putString("server", server)
    }

    /** Unpaired: forget the server and everything from it. */
    fun clear() = prefs.edit { clear() }

    /** The connection as the status screen shows it. */
    var status: String
        get() = prefs.getString("status", "Not connected") ?: "Not connected"
        set(v) = prefs.edit { putString("status", v) }

    var lastMessageAt: Long
        get() = prefs.getLong("lastMessageAt", 0)
        set(v) = prefs.edit { putLong("lastMessageAt", v) }

    fun loadBook(): NoteBook = NoteBook.fromJson(prefs.getString("book", null)?.let(::jsonObject))

    fun saveBook(book: NoteBook) = prefs.edit { putString("book", book.toJson().toString()) }

    fun loadQueue(): List<Act> = ActionQueue.parse(prefs.getString("queue", null)?.let(::jsonArray))

    fun saveQueue(queue: ActionQueue) = prefs.edit { putString("queue", queue.toJson().toString()) }

    fun register(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener) =
        prefs.registerOnSharedPreferenceChangeListener(listener)

    fun unregister(listener: android.content.SharedPreferences.OnSharedPreferenceChangeListener) =
        prefs.unregisterOnSharedPreferenceChangeListener(listener)
}

private fun jsonObject(s: String) = try { JSONObject(s) } catch (_: Exception) { null }
private fun jsonArray(s: String) = try { JSONArray(s) } catch (_: Exception) { null }
