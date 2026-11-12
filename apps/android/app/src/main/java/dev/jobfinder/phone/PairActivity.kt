package dev.jobfinder.phone

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import com.google.android.material.color.MaterialColors
import com.google.android.material.textfield.TextInputLayout
import dev.jobfinder.phone.proto.PairingException
import dev.jobfinder.phone.proto.normalizeBase
import dev.jobfinder.phone.proto.pair
import com.google.android.material.R as M

/**
 * Pairing: `jobfinder://pair?url=<PHONE_URL>&code=<code>` from the QR code in Settings →
 * Phone (the camera app opens it), or the same two typed in by hand. The code becomes this
 * phone's token; then the one-time setup, and the connection starts.
 */
class PairActivity : AppCompatActivity() {
    private lateinit var root: View
    private lateinit var url: EditText
    private lateinit var code: EditText
    private lateinit var urlLayout: TextInputLayout
    private lateinit var codeLayout: TextInputLayout
    private lateinit var pairButton: View
    private lateinit var progress: View
    private lateinit var message: TextView
    private var setup: Setup? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = getString(R.string.pair_title)
        root = setContentWithBars(R.layout.activity_pair)
        url = root.findViewById(R.id.url)
        code = root.findViewById(R.id.code)
        urlLayout = root.findViewById(R.id.url_layout)
        codeLayout = root.findViewById(R.id.code_layout)
        pairButton = root.findViewById(R.id.pair)
        progress = root.findViewById(R.id.progress)
        message = root.findViewById(R.id.message)
        url.setText(Hub.store.url ?: "")
        pairButton.setOnClickListener { startPairing() }
        code.setOnEditorActionListener { _, action, _ ->
            if (action == EditorInfo.IME_ACTION_GO) startPairing()
            action == EditorInfo.IME_ACTION_GO
        }
        handle(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        setup?.refresh()
    }

    @Deprecated("Deprecated in Java")
    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        setup?.refresh()
        Hub.redraw()
    }

    /** A pairing link: fill in the form and pair at once. */
    private fun handle(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme != "jobfinder" || data.host != "pair") return
        data.getQueryParameter("url")?.let(url::setText)
        data.getQueryParameter("code")?.let(code::setText)
        if (url.text.isNotBlank() && code.text.isNotBlank()) startPairing()
    }

    /** What's under the form: progress, or what went wrong (null hides it). */
    private fun say(text: String?, error: Boolean = false) {
        message.text = text ?: ""
        message.visibility = if (text == null) View.GONE else View.VISIBLE
        message.setTextColor(MaterialColors.getColor(message, if (error) androidx.appcompat.R.attr.colorError else M.attr.colorOnSurfaceVariant))
    }

    private fun startPairing() {
        val base = normalizeBase(url.text.toString())
        val c = code.text.toString().trim()
        urlLayout.error = null
        codeLayout.error = null
        say(null)
        if (!base.startsWith("http://", ignoreCase = true) && !base.startsWith("https://", ignoreCase = true)) {
            urlLayout.error = getString(R.string.pair_bad_url)
            return
        }
        if (c.isEmpty()) {
            codeLayout.error = getString(R.string.pair_no_code)
            return
        }
        pairButton.isEnabled = false
        progress.visibility = View.VISIBLE
        say(getString(R.string.pair_pairing))
        val device = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"
        Thread {
            val result = runCatching { pair(ConnectionService.http, base, c, device) }
            runOnUiThread {
                pairButton.isEnabled = true
                progress.visibility = View.GONE
                result.onSuccess { paired ->
                    // A phone pairs with one server: whatever was there before goes.
                    if (Hub.store.paired) Hub.unpair()
                    Hub.store.savePairing(base, paired.token, paired.server)
                    ConnectionService.start(this)
                    showSetup(paired.server.ifEmpty { base })
                }
                result.onFailure { e ->
                    say(
                        if (e is PairingException) e.message else getString(R.string.pair_unreachable, base, e.message ?: e.javaClass.simpleName),
                        error = true,
                    )
                }
            }
        }.start()
    }

    private fun showSetup(server: String) {
        root.findViewById<View>(R.id.form).visibility = View.GONE
        root.findViewById<TextView>(R.id.done_title).text = getString(R.string.pair_done_title, server)
        val rows = root.findViewById<ViewGroup>(R.id.setup_rows)
        rows.removeAllViews()
        val s = Setup(this)
        setup = s
        rows.addView(s.view(this))
        root.findViewById<View>(R.id.finish).setOnClickListener {
            startActivity(Intent(this@PairActivity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
            finish()
        }
        root.findViewById<View>(R.id.after).visibility = View.VISIBLE
    }
}
