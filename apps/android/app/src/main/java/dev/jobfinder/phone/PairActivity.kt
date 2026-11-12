package dev.jobfinder.phone

import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import dev.jobfinder.phone.proto.PairingException
import dev.jobfinder.phone.proto.normalizeBase
import dev.jobfinder.phone.proto.pair

/**
 * Pairing: `jobfinder://pair?url=<PHONE_URL>&code=<code>` from the QR code in Settings →
 * Phone (the camera app opens it), or the same two typed in by hand. The code becomes this
 * phone's token; then the one-time setup, and the connection starts.
 */
class PairActivity : AppCompatActivity() {
    private lateinit var url: EditText
    private lateinit var code: EditText
    private lateinit var pairButton: Button
    private lateinit var message: TextView
    private lateinit var form: View
    private lateinit var after: LinearLayout
    private var setup: Setup? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        title = "Pair with job-finder"
        val pad = dp(this, 16)
        url = EditText(this).apply {
            hint = "Server, e.g. https://home.tailnet.ts.net/phone"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setText(Hub.store.url ?: "")
        }
        code = EditText(this).apply {
            hint = "Pairing code"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
        }
        pairButton = Button(this).apply {
            text = "Pair"
            setOnClickListener { startPairing() }
        }
        message = TextView(this)
        form = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(TextView(this@PairActivity).apply {
                text = "Scan the code in job-finder's Settings → Phone with the camera, or type the server and code shown under it."
            })
            addView(url)
            addView(code)
            addView(pairButton)
        }
        after = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
        }
        setContentView(ScrollView(this).apply {
            addView(LinearLayout(this@PairActivity).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(pad, pad, pad, pad)
                addView(form)
                addView(message)
                addView(after)
            })
        })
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

    private fun startPairing() {
        val base = normalizeBase(url.text.toString())
        val c = code.text.toString().trim()
        if (!base.startsWith("http://", ignoreCase = true) && !base.startsWith("https://", ignoreCase = true)) {
            message.text = "The server address starts with https:// (or http://), and ends in /phone."
            return
        }
        if (c.isEmpty()) {
            message.text = "Type the pairing code shown in Settings → Phone."
            return
        }
        pairButton.isEnabled = false
        message.text = "Pairing…"
        val device = "${Build.MANUFACTURER.replaceFirstChar { it.uppercase() }} ${Build.MODEL}"
        Thread {
            val result = runCatching { pair(ConnectionService.http, base, c, device) }
            runOnUiThread {
                pairButton.isEnabled = true
                result.onSuccess { paired ->
                    // A phone pairs with one server: whatever was there before goes.
                    if (Hub.store.paired) Hub.unpair()
                    Hub.store.savePairing(base, paired.token, paired.server)
                    ConnectionService.start(this)
                    showSetup(paired.server.ifEmpty { base })
                }
                result.onFailure { e ->
                    message.text = if (e is PairingException) e.message else "Couldn't reach $base: ${e.message ?: e.javaClass.simpleName}"
                }
            }
        }.start()
    }

    private fun showSetup(server: String) {
        form.visibility = View.GONE
        message.text = "Paired with $server. A few one-time settings keep it connected:"
        after.removeAllViews()
        val s = Setup(this)
        setup = s
        after.addView(s.view(this))
        after.addView(Button(this).apply {
            text = "Done"
            setOnClickListener {
                startActivity(Intent(this@PairActivity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
                finish()
            }
        })
        after.visibility = View.VISIBLE
    }
}
