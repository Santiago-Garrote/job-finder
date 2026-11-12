package dev.jobfinder.phone

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.RemoteInput

/** A notification button or reply box was used: send its `send`, verbatim, with what was typed. */
class ActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION) return
        val note = intent.getStringExtra(NOTE) ?: return
        val send = intent.getStringExtra(SEND) ?: return
        val value = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(VALUE)?.toString()
        Hub.act(note, send, value)
    }

    companion object {
        const val ACTION = "dev.jobfinder.phone.ACT"
        const val NOTE = "note"
        const val SEND = "send"
        const val VALUE = "value"
    }
}

/** Starts the connection after a reboot or an app update, when paired. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (Hub.store.paired) ConnectionService.start(context)
    }
}
