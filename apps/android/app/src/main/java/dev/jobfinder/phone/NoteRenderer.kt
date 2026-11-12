package dev.jobfinder.phone

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import androidx.core.content.LocusIdCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import dev.jobfinder.phone.proto.Bubbles
import dev.jobfinder.phone.proto.Changes
import dev.jobfinder.phone.proto.Destination
import dev.jobfinder.phone.proto.Note
import dev.jobfinder.phone.proto.NoteAction
import dev.jobfinder.phone.proto.NoteIds
import dev.jobfinder.phone.proto.destinationOf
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
                NotificationChannel(NEEDS_YOU, context.getString(R.string.channel_needs_you), NotificationManager.IMPORTANCE_HIGH).apply {
                    description = context.getString(R.string.channel_needs_you_about)
                },
                NotificationChannel(NEWS, context.getString(R.string.channel_news), NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = context.getString(R.string.channel_news_about)
                },
                NotificationChannel(CONNECTED, context.getString(R.string.channel_connected), NotificationManager.IMPORTANCE_LOW).apply {
                    description = context.getString(R.string.channel_connected_about)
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
 *
 * A note with a bubble page is a conversation (MessagingStyle, from job-finder as a Person)
 * tied to a long-lived dynamic shortcut of its own, with BubbleMetadata: Android can show it
 * as a bubble, which opens BubbleActivity. The shortcut goes when the note does.
 */
class NoteRenderer(private val context: Context) {
    private val nm = context.getSystemService(NotificationManager::class.java)
    private val icon by lazy { IconCompat.createWithResource(context, R.mipmap.ic_launcher) }
    private val sender by lazy {
        Person.Builder().setKey("job-finder").setName(context.getString(R.string.app_name)).setIcon(icon).setBot(true).setImportant(true).build()
    }
    private val you by lazy { Person.Builder().setKey("you").setName(context.getString(R.string.you)).build() }

    fun apply(changes: Changes) {
        for (id in changes.cancel) {
            nm.cancel(NoteIds.notificationId(id))
            removeShortcut(id)
        }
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
            .setColor(ContextCompat.getColor(context, R.color.notification_accent))
            .setContentTitle(note.title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(big))
            .setOnlyAlertOnce(true)
            .setSilent(!alert)
            .setShowWhen(true)
            .setCategory(if (note.channel == Note.NEEDS_YOU) NotificationCompat.CATEGORY_REMINDER else NotificationCompat.CATEGORY_MESSAGE)
            .setContentIntent(open(note, nid, 9, destinationOf(note, note.tapTarget)) ?: openApp(nid))
        if (Bubbles.wants(note) && pushShortcut(note)) asConversation(b, note, nid, big)
        note.actions.take(3).forEachIndexed { i, a -> action(note, nid, i, a)?.let(b::addAction) }
        return b.build()
    }

    /** A conversation with job-finder, tied to the note's shortcut, that Android may show as a bubble. */
    private fun asConversation(b: NotificationCompat.Builder, note: Note, nid: Int, text: String) {
        val sid = Bubbles.shortcutId(note.id)
        val style = NotificationCompat.MessagingStyle(you)
            .setConversationTitle(note.title)
            .setGroupConversation(false)
            .addMessage(text.ifEmpty { note.title }, System.currentTimeMillis(), sender)
        // A bubble's intent must be mutable (Android fills in how it's shown).
        val bubbleIntent = PendingIntent.getActivity(
            context, nid * 16 + 11, BubbleActivity.intent(context, note),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE,
        )
        val bubble = NotificationCompat.BubbleMetadata.Builder(bubbleIntent, icon)
            .setDesiredHeight(600)
            .setAutoExpandBubble(false)
            .setSuppressNotification(false)
            .build()
        b.setStyle(style)
            .setShortcutId(sid)
            .setLocusId(LocusIdCompat(sid))
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setBubbleMetadata(bubble)
    }

    /** The note's long-lived shortcut, which a conversation (and so a bubble) needs; false when it couldn't be made. */
    private fun pushShortcut(note: Note): Boolean = try {
        val sid = Bubbles.shortcutId(note.id)
        val label = note.title.ifBlank { context.getString(R.string.app_name) }
        ShortcutManagerCompat.pushDynamicShortcut(
            context,
            ShortcutInfoCompat.Builder(context, sid)
                .setShortLabel(label.take(40))
                .setLongLabel(label.take(120))
                .setIcon(icon)
                .setIntent(BubbleActivity.intent(context, note))
                .setLongLived(true)
                .setPerson(sender)
                .setLocusId(LocusIdCompat(sid))
                .build(),
        )
        true
    } catch (e: Exception) {
        Log.w("JobFinder", "no shortcut for ${note.id}: $e")
        false
    }

    private fun removeShortcut(noteId: String) {
        // Removing a long-lived shortcut also takes away its bubble.
        runCatching { ShortcutManagerCompat.removeLongLivedShortcuts(context, listOf(Bubbles.shortcutId(noteId))) }
    }

    private fun action(note: Note, nid: Int, index: Int, a: NoteAction): NotificationCompat.Action? {
        if (a.open != null) {
            // The bubble's page (full screen from a button), or a link; no button when it leads nowhere.
            val pi = open(note, nid, index, destinationOf(note, a.open)) ?: return null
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

    /** The note's bubble page (full screen: from a button or a tap, Android opens real bubbles itself), or a link in the browser. */
    private fun open(note: Note, nid: Int, slot: Int, to: Destination?): PendingIntent? {
        val intent = when (to) {
            null -> return null
            is Destination.Bubble -> BubbleActivity.intent(context, note)
            is Destination.Link -> {
                if (to.url.isBlank()) return null
                val base = Hub.store.url ?: return null
                Intent(Intent.ACTION_VIEW, Uri.parse(resolveUrl(base, to.url)))
            }
        }.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return PendingIntent.getActivity(context, nid * 16 + slot, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun openApp(nid: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        return PendingIntent.getActivity(context, nid * 16 + 10, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }
}
