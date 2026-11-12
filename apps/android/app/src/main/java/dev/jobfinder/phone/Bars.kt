package dev.jobfinder.phone

import android.graphics.Color
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.Toolbar
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * A screen's content under a title bar of its own, clear of the status and navigation bars
 * and the keyboard. From Android 15 apps are drawn edge to edge whatever they ask, and the
 * theme's own action bar then covers the top of the content, so the app draws its own.
 */
fun AppCompatActivity.setContentWithBars(content: View) {
    val toolbar = Toolbar(this).apply {
        setBackgroundColor(ContextCompat.getColor(context, R.color.brand))
        setTitleTextColor(Color.WHITE)
    }
    val root = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        addView(toolbar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    }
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
}
