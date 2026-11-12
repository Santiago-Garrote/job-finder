package dev.jobfinder.phone

import android.content.Intent
import android.content.SharedPreferences
import android.content.res.ColorStateList
import android.net.Uri
import android.os.Bundle
import android.text.format.DateUtils
import android.view.LayoutInflater
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.color.MaterialColors
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import dev.jobfinder.phone.proto.Destination
import dev.jobfinder.phone.proto.Note
import dev.jobfinder.phone.proto.destinationOf
import dev.jobfinder.phone.proto.resolveUrl
import com.google.android.material.R as M

/** Status: the server and the connection, the notes it has now, the setup, and Unpair (in the menu). */
class MainActivity : AppCompatActivity() {
    private lateinit var root: View
    private lateinit var notes: LinearLayout
    private lateinit var setup: Setup

    /** The setup list open or folded; null follows what's left to do (open until it's all done). */
    private var setupOpen: Boolean? = null

    private val onPrefs = SharedPreferences.OnSharedPreferenceChangeListener { _, _ -> runOnUiThread { render() } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = getString(R.string.app_name)
        root = setContentWithBars(R.layout.activity_main)
        notes = root.findViewById(R.id.notes)
        setup = Setup(this)
        root.findViewById<ViewGroup>(R.id.setup_rows).addView(setup.view(this))
        setup.onRefresh = ::renderSetup
        root.findViewById<View>(R.id.setup_header).setOnClickListener {
            setupOpen = !isSetupOpen()
            renderSetup()
        }
        root.findViewById<View>(R.id.reconnect).setOnClickListener { ConnectionService.start(this) }
        root.findViewById<View>(R.id.enter_code).setOnClickListener { startActivity(Intent(this, PairActivity::class.java)) }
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

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menuInflater.inflate(R.menu.main, menu)
        return true
    }

    override fun onPrepareOptionsMenu(menu: Menu): Boolean {
        menu.findItem(R.id.unpair).isVisible = Hub.store.paired
        return super.onPrepareOptionsMenu(menu)
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean {
        if (item.itemId == R.id.unpair) {
            confirmUnpair()
            return true
        }
        return super.onOptionsItemSelected(item)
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
        root.findViewById<View>(R.id.status_card).visibility = if (paired) View.VISIBLE else View.GONE
        root.findViewById<View>(R.id.paired_views).visibility = if (paired) View.VISIBLE else View.GONE
        root.findViewById<View>(R.id.unpaired_card).visibility = if (paired) View.GONE else View.VISIBLE
        root.findViewById<View>(R.id.unpaired_removed).visibility =
            if (!paired && store.status.startsWith("Removed")) View.VISIBLE else View.GONE
        invalidateOptionsMenu()
        if (!paired) return

        renderStatus()
        notes.removeAllViews()
        val current = Hub.notes()
        root.findViewById<View>(R.id.empty).visibility = if (current.isEmpty()) View.VISIBLE else View.GONE
        val inflater = LayoutInflater.from(this)
        for (n in current) notes.addView(noteCard(inflater, n))
    }

    /** The connection, from the status line ConnectionService keeps: a coloured dot, a word, and the details. */
    private fun renderStatus() {
        val store = Hub.store
        val status = store.status
        val (word, color, detail) = when {
            status.startsWith("Connected") -> Triple(R.string.status_connected, harmonized(R.color.status_ok), null)
            status.startsWith("Connecting") -> Triple(R.string.status_connecting, harmonized(R.color.status_wait), null)
            // "Offline (<reason>); retrying in N s": the reason and the wait are worth reading.
            status.startsWith("Offline") -> Triple(
                R.string.status_offline,
                attr(androidx.appcompat.R.attr.colorError),
                status.removePrefix("Offline (").replaceFirst("); ", " · "),
            )
            else -> Triple(R.string.status_stopped, attr(M.attr.colorOutline), null)
        }
        root.findViewById<TextView>(R.id.status_title).setText(word)
        root.findViewById<View>(R.id.status_dot).backgroundTintList = ColorStateList.valueOf(color)
        val host = store.url?.let { Uri.parse(it).host ?: it } ?: ""
        root.findViewById<TextView>(R.id.status_server).text =
            listOfNotNull(store.serverName?.takeIf { it.isNotEmpty() }, host.takeIf { it.isNotEmpty() }).joinToString(" · ")
        val last = store.lastMessageAt.takeIf { it > 0 }?.let {
            getString(R.string.main_last_message, DateUtils.getRelativeTimeSpanString(it, System.currentTimeMillis(), DateUtils.SECOND_IN_MILLIS))
        }
        val details = listOfNotNull(detail, last).joinToString("\n")
        root.findViewById<TextView>(R.id.status_detail).apply {
            text = details
            visibility = if (details.isEmpty()) View.GONE else View.VISIBLE
        }
    }

    private fun noteCard(inflater: LayoutInflater, n: Note): View {
        val card = inflater.inflate(R.layout.item_note, notes, false)
        val needsYou = n.channel == Note.NEEDS_YOU
        card.findViewById<ImageView>(R.id.note_icon).apply {
            setImageResource(if (needsYou) R.drawable.ic_needs_you else R.drawable.ic_news)
            backgroundTintList = ColorStateList.valueOf(attr(if (needsYou) M.attr.colorPrimaryContainer else M.attr.colorTertiaryContainer))
            imageTintList = ColorStateList.valueOf(attr(if (needsYou) M.attr.colorOnPrimaryContainer else M.attr.colorOnTertiaryContainer))
        }
        card.findViewById<TextView>(R.id.note_title).text = n.title
        card.findViewById<TextView>(R.id.note_body).apply {
            text = n.body
            visibility = if (n.body.isEmpty()) View.GONE else View.VISIBLE
        }
        card.findViewById<TextView>(R.id.note_status).apply {
            text = n.status ?: ""
            visibility = if (n.status.isNullOrEmpty()) View.GONE else View.VISIBLE
        }
        val open: (() -> Unit)? = when (val to = destinationOf(n, n.tapTarget)) {
            is Destination.Bubble -> { { startActivity(BubbleActivity.intent(this, n)) } }
            is Destination.Link -> { { openLink(to.url) } }
            null -> null
        }
        card.findViewById<View>(R.id.note_open).visibility = if (open != null) View.VISIBLE else View.GONE
        if (open != null) card.setOnClickListener { open() } else card.isClickable = false
        return card
    }

    private fun isSetupOpen() = setupOpen ?: (setup.doneCount < setup.total)

    /** The setup card: its progress, and the list open or folded. */
    private fun renderSetup() {
        val open = isSetupOpen()
        val allDone = setup.doneCount >= setup.total
        root.findViewById<TextView>(R.id.setup_progress).text =
            if (allDone) getString(R.string.main_setup_all_done) else getString(R.string.main_setup_progress, setup.doneCount, setup.total)
        root.findViewById<View>(R.id.setup_rows).visibility = if (open) View.VISIBLE else View.GONE
        root.findViewById<View>(R.id.setup_expand).rotation = if (open) 180f else 0f
        root.findViewById<View>(R.id.setup_header).contentDescription =
            "${getString(R.string.main_setup)}, ${root.findViewById<TextView>(R.id.setup_progress).text}. " +
            getString(if (open) R.string.main_setup_hide else R.string.main_setup_show)
    }

    private fun attr(id: Int) = MaterialColors.getColor(root, id)

    /** A fixed colour moved a little toward the theme's (dynamic) primary, so it sits well with it. */
    private fun harmonized(id: Int) = MaterialColors.harmonizeWithPrimary(this, ContextCompat.getColor(this, id))

    private fun openLink(link: String) {
        val base = Hub.store.url ?: return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(resolveUrl(base, link))))
        } catch (_: Exception) {
            Toast.makeText(this, getString(R.string.no_app_opens, link), Toast.LENGTH_SHORT).show()
        }
    }

    private fun confirmUnpair() {
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.main_unpair_title)
            .setMessage(R.string.main_unpair_message)
            .setPositiveButton(R.string.main_unpair) { _, _ ->
                Hub.unpair()
                render()
            }
            .setNegativeButton(R.string.cancel, null)
            .show()
    }
}
