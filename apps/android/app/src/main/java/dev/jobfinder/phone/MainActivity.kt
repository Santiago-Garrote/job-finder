package dev.jobfinder.phone

import android.content.Intent
import android.content.SharedPreferences
import android.net.Uri
import android.os.Bundle
import android.text.format.DateUtils
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import dev.jobfinder.phone.proto.linkFor
import dev.jobfinder.phone.proto.resolveUrl

/** Status: the server, the connection, the notes it has now, the setup shortcuts, and Unpair. */
class MainActivity : AppCompatActivity() {
    private lateinit var status: TextView
    private lateinit var notes: LinearLayout
    private lateinit var setup: Setup
    private lateinit var pairedViews: LinearLayout
    private lateinit var unpairedViews: LinearLayout

    private val onPrefs = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> runOnUiThread { render() } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "job-finder"
        val pad = dp(this, 16)
        status = TextView(this).apply { setTextIsSelectable(true) }
        notes = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        setup = Setup(this)
        pairedViews = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(heading("Notes"))
            addView(notes)
            addView(heading("Setup"))
            addView(setup.view(this@MainActivity))
            addView(Button(this@MainActivity).apply {
                text = "Reconnect now"
                setOnClickListener { ConnectionService.start(this@MainActivity) }
            })
            addView(Button(this@MainActivity).apply {
                text = "Unpair"
                setOnClickListener { confirmUnpair() }
            })
        }
        unpairedViews = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(TextView(this@MainActivity).apply {
                text = "Not paired. In job-finder, open Settings → Phone → Pair a phone and scan the code with the camera, or:"
            })
            addView(Button(this@MainActivity).apply {
                text = "Enter server and code"
                setOnClickListener { startActivity(Intent(this@MainActivity, PairActivity::class.java)) }
            })
        }
        setContentView(ScrollView(this).apply {
            addView(LinearLayout(this@MainActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(pad, pad, pad, pad)
                addView(status)
                addView(unpairedViews)
                addView(pairedViews)
            })
        })
    }

    override fun onResume() {
        super.onResume()
        Hub.store.register(onPrefs)
        // Opening the app (re)starts the connection, as booting does.
        if (Hub.store.paired) ConnectionService.start(this)
        setup.refresh()
        render()
    }

    override fun onPause() {
        Hub.store.unregister(onPrefs)
        super.onPause()
    }

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        setup.refresh()
        Hub.redraw()
    }

    private fun render() {
        val store = Hub.store
        val paired = store.paired
        pairedViews.visibility = if (paired) LinearLayout.VISIBLE else LinearLayout.GONE
        unpairedViews.visibility = if (paired) LinearLayout.GONE else LinearLayout.VISIBLE
        val last = store.lastMessageAt.takeIf { it > 0 }?.let {
            DateUtils.getRelativeTimeSpanString(it, System.currentTimeMillis(), DateUtils.SECOND_IN_MILLIS)
        }
        status.text = if (!paired) {
            store.status.takeIf { it.startsWith("Removed") } ?: ""
        } else {
            listOfNotNull(
                "Server: ${store.serverName?.takeIf { it.isNotEmpty() }?.let { "$it · " } ?: ""}${store.url}",
                store.status,
                last?.let { "Last message: $it" },
            ).joinToString("\n")
        }

        notes.removeAllViews()
        val current = Hub.notes()
        if (current.isEmpty()) notes.addView(TextView(this).apply { text = "Nothing needs you." })
        for (n in current) {
            notes.addView(TextView(this).apply {
                text = listOfNotNull(n.title, n.body.takeIf { it.isNotEmpty() }, n.status?.let { "→ $it" }).joinToString("\n")
                setPadding(0, dp(context, 6), 0, dp(context, 6))
                val link = linkFor(n, n.tapTarget)
                if (link != null) setOnClickListener { openLink(link) }
            })
        }
    }

    private fun openLink(link: String) {
        val base = Hub.store.url ?: return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(resolveUrl(base, link))))
        } catch (_: Exception) {
            Toast.makeText(this, "No app opens $link", Toast.LENGTH_SHORT).show()
        }
    }

    private fun confirmUnpair() {
        AlertDialog.Builder(this)
            .setTitle("Unpair?")
            .setMessage("This phone forgets the server and stops getting notes. Remove it in Settings → Phone too.")
            .setPositiveButton("Unpair") { _, _ ->
                Hub.unpair()
                render()
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun heading(text: String) = TextView(this).apply {
        this.text = text
        textSize = 18f
        setPadding(0, dp(context, 16), 0, dp(context, 4))
    }
}
