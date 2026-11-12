package dev.jobfinder.phone

import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import androidx.activity.enableEdgeToEdge
import androidx.annotation.LayoutRes
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.appbar.MaterialToolbar
import com.google.android.material.color.MaterialColors

/**
 * A screen's content under a title bar of its own, clear of the status and navigation bars
 * and the keyboard. From Android 15 apps are drawn edge to edge whatever they ask, and the
 * theme's own action bar then covers the top of the content, so the app draws its own; on
 * older Androids `enableEdgeToEdge` makes them match (and picks light or dark bar icons).
 */
fun AppCompatActivity.setContentWithBars(@LayoutRes layout: Int): View {
    enableEdgeToEdge()
    val toolbar = MaterialToolbar(this).apply {
        // The surface colour, like the screen: Material 3's top app bar, not a coloured slab.
        setBackgroundColor(MaterialColors.getColor(this, com.google.android.material.R.attr.colorSurface))
    }
    val root = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        addView(toolbar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    val content = layoutInflater.inflate(layout, root, false)
    root.addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
        val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
        // The bar's colour runs up behind the status bar; the content stops above the navigation bar or the keyboard.
        toolbar.setPadding(bars.left, bars.top, bars.right, 0)
        content.setPadding(bars.left, 0, bars.right, maxOf(bars.bottom, ime.bottom))
        WindowInsetsCompat.CONSUMED
    }
    setContentView(root)
    setSupportActionBar(toolbar)
    return content
}
