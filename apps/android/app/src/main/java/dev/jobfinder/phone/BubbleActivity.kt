package dev.jobfinder.phone

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import com.google.android.material.button.MaterialButton
import com.google.android.material.color.MaterialColors
import dev.jobfinder.phone.proto.Note
import dev.jobfinder.phone.proto.resolveUrl
import dev.jobfinder.phone.proto.sameOrigin
import dev.jobfinder.phone.proto.tokenCookie

/**
 * A note's bubble page (PLAN-phone.md, step 3): a WebView on `<server><bubble.href>`, signed
 * in with the device token as a cookie for the server alone. It runs inside a bubble
 * (resizable, embeddable, a document per note) or, when bubbles are off, full screen from
 * the notification.
 *
 * The page's bridge, `JobFinder`: `done()` closes it and its notification, and
 * `openExternal(url)` opens the browser. Pages off the server open in the browser too. It
 * closes by itself when its note is removed.
 */
class BubbleActivity : AppCompatActivity() {
    private lateinit var noteId: String
    private var web: WebView? = null
    private lateinit var message: TextView
    private lateinit var retry: MaterialButton
    private var base: String? = null

    private val onRemoved: (String) -> Unit = { id -> if (id == noteId) runOnUiThread { finish() } }

    @SuppressLint("SetJavaScriptEnabled") // The page is the server's own: htmx needs scripts.
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val id = intent.getStringExtra(NOTE)
        val href = intent.getStringExtra(HREF)
        if (id == null || href == null) return finish()
        noteId = id
        title = intent.getStringExtra(TITLE) ?: getString(R.string.app_name)

        message = TextView(this).apply {
            setPadding(dp(context, 24), dp(context, 24), dp(context, 24), dp(context, 16))
            setTextAppearance(com.google.android.material.R.style.TextAppearance_Material3_BodyLarge)
            setTextColor(MaterialColors.getColor(this, com.google.android.material.R.attr.colorOnSurface))
            visibility = View.GONE
        }
        retry = MaterialButton(this, null, com.google.android.material.R.attr.materialButtonTonalStyle).apply {
            text = getString(R.string.bubble_retry)
            visibility = View.GONE
            setOnClickListener { load(href) }
        }
        val webView = WebView(this).apply {
            // The page's own background while it loads, not a white flash in the dark.
            setBackgroundColor(ContextCompat.getColor(context, R.color.page_background))
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.setSupportMultipleWindows(false)
            settings.javaScriptCanOpenWindowsAutomatically = false
            // The page has its own dark colours (prefers-color-scheme).
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
            }
            addJavascriptInterface(Bridge(), "JobFinder")
            webViewClient = Client()
        }
        web = webView
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(message)
            addView(retry, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                marginStart = dp(context, 24)
            })
            addView(webView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        }
        // Edge to edge: keep the page clear of the status and navigation bars and of the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime() or WindowInsetsCompat.Type.displayCutout())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        // No title bar (Theme.JobFinder.Bubble): in a bubble or full screen, the page names itself.
        enableEdgeToEdge()
        setContentView(FrameLayout(this).apply { addView(root) })

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web?.canGoBack() == true) web?.goBack() else finish()
            }
        })
        Hub.onRemoved(onRemoved)
        // Gone already (done elsewhere while this was in the recents): nothing to show.
        if (Hub.notes().none { it.id == noteId }) {
            Toast.makeText(this, R.string.bubble_gone, Toast.LENGTH_SHORT).show()
            return finish()
        }
        load(href)
    }

    /** Sign the WebView in for the server alone, then open the page. */
    private fun load(href: String) {
        val store = Hub.store
        val server = store.url
        val token = store.token
        val cookie = if (server != null && token != null) tokenCookie(server, token) else null
        if (server == null || cookie == null) return show(getString(R.string.bubble_not_paired), canRetry = false)
        base = server
        show(null, canRetry = false)
        val cookies = CookieManager.getInstance()
        cookies.setAcceptCookie(true)
        cookies.setAcceptThirdPartyCookies(web!!, false)
        cookies.setCookie(cookie.first, cookie.second) {
            cookies.flush()
            web?.loadUrl(resolveUrl(server, href))
        }
    }

    private fun show(text: String?, canRetry: Boolean) {
        message.text = text ?: ""
        message.visibility = if (text == null) View.GONE else View.VISIBLE
        retry.visibility = if (canRetry) View.VISIBLE else View.GONE
    }

    private fun openExternal(url: String) {
        val uri = Uri.parse(url)
        if (uri.scheme != "http" && uri.scheme != "https") return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: Exception) {
            Toast.makeText(this, getString(R.string.no_app_opens, url), Toast.LENGTH_SHORT).show()
        }
    }

    private inner class Client : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            val server = base ?: return true
            if (sameOrigin(url, server)) return false
            // Not the server's: the browser, never this WebView (which carries the token cookie for the server).
            openExternal(url)
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (request.isForMainFrame) show(getString(R.string.bubble_offline, error.description), canRetry = true)
        }

        /** The page's renderer crashed or was killed for memory: this WebView is unusable; close, the note stays. */
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (view === web) {
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                web = null
            }
            finish()
            return true
        }
    }

    /** What the page can ask of the app (window.JobFinder). Called off the main thread. */
    private inner class Bridge {
        /** The page's note is done: close, and its notification goes at once. */
        @JavascriptInterface
        fun done() = runOnUiThread {
            Hub.close(noteId)
            finish()
        }

        @JavascriptInterface
        fun openExternal(url: String) = runOnUiThread { this@BubbleActivity.openExternal(url) }
    }

    override fun onDestroy() {
        Hub.offRemoved(onRemoved)
        web?.apply {
            removeJavascriptInterface("JobFinder")
            destroy()
        }
        web = null
        super.onDestroy()
    }

    companion object {
        const val NOTE = "note"
        const val HREF = "href"
        const val TITLE = "title"

        /** The bubble page of a note that has one: in a bubble (BubbleMetadata), from a tap, a button or a shortcut. */
        fun intent(context: Context, note: Note): Intent = Intent(context, BubbleActivity::class.java)
            .setAction(Intent.ACTION_VIEW)
            // One per note, so each keeps its own PendingIntent and document.
            .setData(Uri.parse("jobfinder-bubble://note/${Uri.encode(note.id)}"))
            .putExtra(NOTE, note.id)
            .putExtra(HREF, note.bubble ?: "")
            .putExtra(TITLE, note.title)
    }
}
