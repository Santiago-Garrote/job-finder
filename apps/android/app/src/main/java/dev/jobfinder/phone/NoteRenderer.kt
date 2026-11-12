package dev.jobfinder.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import dev.jobfinder.phone.proto.Changes
import dev.jobfinder.phone.proto.Note
import dev.jobfinder.phone.proto.NoteAction
import dev.jobfinder.phone.proto.NoteIds
import dev.jobfinder.phone.proto.linkFor
import dev.jobfinder.phone.proto.resolveUrl

object Channels {
    /** The foreground service's own notification: turn this channel off once, the service keeps running. */
    const val CONNECTED = "connected"
    const val NEEDS_YOU = Note.NEEDS_YOU
    const val NEWS = Note.NEWS

    fun create(context: Context) {
        val nm = context.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannels(
            listOf(
                NotificationChannel(NEEDS_YOU, "Needs you", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "Questions and applications waiting on you"
                },
                NotificationChannel(NEWS, "News", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "Replies, the daily summary, problems"
                },
                NotificationChannel(CONNECTED, "Connected", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shown while the app keeps its connection to the server. Turn it off: the connection keeps running."
                    setShowBadge(false)
                },
            ),
        )
    }
}

/**
 * A note → a notification: its channel, title, body and status, up to 3 actions (buttons,
 * or reply boxes with the choices as smart replies), and what tapping it opens. Nothing
 * here interprets an action's `send`: it rides in the intent to ActionReceiver as is.
 */
class NoteRenderer(private val context: Context) {
    private val nm = context.getSystemService(NotificationManager::class.java)

    fun apply(changes: Changes) {
        for (id in changes.cancel) nm.cancel(NoteIds.notificationId(id))
        for (p in changes.post) {
            try {
                nm.notify(NoteIds.notificationId(p.note.id), build(p.note, p.alert))
            } catch (_: SecurityException) {
                // No notification permission yet: Hub.redraw() shows them once it's given.
            }
        }
    }

    fun build(note: Note, alert: Boolean): Notification {
        val nid = NoteIds.notificationId(note.id)
        val text = note.status ?: note.body
        val big = listOfNotNull(note.body.takeIf { it.isNotEmpty() }, note.status).joinToString("\n\n")
        val b = NotificationCompat.Builder(context, note.channel)
            .setSmallIcon(R.drawable.ic_note)
            .setContentTitle(note.title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(big))
            .setOnlyAlertOnce(true)
            .setSilent(!alert)
            .setShowWhen(true)
            .setCategory(if (note.channel == Note.NEEDS_YOU) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(open(nid, 9, linkFor(note, note.tapTarget)) ?: openApp(nid))
        note.actions.take(3).forEachIndexed { i, a -> action(note, nid, i, a)?.let(b::addAction) }
        return b.build()
    }

    private fun action(note: Note, nid: Int, index: Int, a: NoteAction): NotificationCompat.Action? {
        if (a.open != null) {
            // Step 3 turns `open: "bubble"` into BubbleActivity; for now its note's link, or no button.
            val pi = open(nid, index, linkFor(note, a.open)) ?: return null
            return NotificationCompat.Action.Builder(0, a.label, pi).build()
        }
        val send = a.send ?: return null
        val intent = Intent(context, ActionReceiver::class.java)
            .setAction(ActionReceiver.ACTION)
            // A distinct data URI per button, so each keeps its own PendingIntent.
            .setData(Uri.parse("jobfinder-act://${Uri.encode(note.id)}/$index"))
            .putExtra(ActionReceiver.NOTE, note.id)
            .putExtra(ActionReceiver.SEND, send)
        val input = a.input
        if (input == null) {
            val pi = PendingIntent.getBroadcast(context, nid, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            return NotificationCompat.Action.Builder(0, a.label, pi).build()
        }
        // A reply box: the system writes what you type into the intent, so it must be mutable.
        val pi = PendingIntent.getBroadcast(context, nid, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE)
        val remote = RemoteInput.Builder(ActionReceiver.VALUE)
            .setLabel(input.placeholder.ifEmpty { a.label })
            .apply { if (input.choices.isNotEmpty()) setChoices(input.choices.toTypedArray()) }
            .build()
        return NotificationCompat.Action.Builder(0, a.label, pi)
            .addRemoteInput(remote)
            .setAllowGeneratedReplies(false)
            .setSemanticAction(NotificationCompat.Action.SEMANTIC_ACTION_REPLY)
            .build()
    }

    /** The phone's browser on `url` (relative ones against the server). */
    private fun open(nid: Int, slot: Int, url: String?): PendingIntent? {
        if (url.isNullOrBlank()) return null
        val base = Hub.store.url ?: return null
        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(resolveUrl(base, url))).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(context, nid * 16 + slot, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun openApp(nid: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(context, nid * 16 + 10, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}
