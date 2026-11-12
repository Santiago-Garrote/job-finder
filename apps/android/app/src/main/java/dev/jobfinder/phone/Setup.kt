package dev.jobfinder.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.TypedValue
import android.view.View
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView

/**
 * The one-time setup after pairing (PLAN-phone.md, "Why a background service"), as rows of
 * "what · done? · button". PairActivity walks through it and MainActivity keeps it at hand.
 */
class Setup(private val activity: Activity) {
    private class Step(val title: String, val hint: String, val done: () -> Boolean?, val go: () -> Unit)

    private val steps = buildList {
        if (Build.VERSION.SDK_INT >= 33) {
            add(Step("Allow notifications", "So notes can show up at all.", ::notificationsAllowed, ::askNotifications))
        }
        add(Step("No battery restrictions", "So Android doesn't put the connection to sleep.", ::batteryExempt, ::askBattery))
        if (Build.MANUFACTURER.equals("samsung", ignoreCase = true)) {
            add(Step("Never sleeping apps (Samsung)", "Battery → Background usage limits → Never sleeping apps → add job-finder.", { null }, ::openSamsungBattery))
        }
        add(Step("Turn off \"Connected\"", "Hides the always-there notification; the connection keeps running.", ::connectedChannelOff, ::openConnectedChannel))
    }

    private val rows = mutableListOf<Pair<Step, TextView>>()

    fun view(context: Context): View = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        for (s in steps) {
            val state = TextView(context).apply { setTypeface(typeface, Typeface.BOLD) }
            val row = LinearLayout(context).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(0, dp(context, 8), 0, dp(context, 8))
                addView(state)
                addView(TextView(context).apply { text = s.hint })
                addView(Button(context).apply {
                    text = "Open"
                    setOnClickListener { s.go() }
                })
            }
            rows += s to state
            addView(row)
        }
        refresh()
    }

    /** Call from onResume: the settings screens report nothing back. */
    fun refresh() {
        for ((s, state) in rows) {
            state.text = when (s.done()) {
                true -> "✓ ${s.title}"
                false -> "• ${s.title}"
                null -> "? ${s.title}"
            }
        }
    }

    private fun notificationsAllowed(): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun askNotifications() {
        if (notificationsAllowed()) return
        if (Build.VERSION.SDK_INT >= 33 && !activity.shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS) && asked) {
            // Refused twice: only the settings screen can allow it now.
            start(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
        } else {
            asked = true
            activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATIONS)
        }
    }

    private var asked = false

    private fun batteryExempt(): Boolean =
        activity.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(activity.packageName)

    @SuppressLint("BatteryLife") // The whole point: one socket that must stay up.
    private fun askBattery() {
        if (batteryExempt()) {
            start(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            return
        }
        start(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${activity.packageName}")))
    }

    private fun openSamsungBattery() {
        // One UI's "Background usage limits" page; else the app's own settings page.
        val ok = start(Intent(Intent.ACTION_VIEW, Uri.parse("devicecare://dc.app_power_management/app_power_management_dashboard")))
        if (!ok) start(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
    }

    private fun connectedChannelOff(): Boolean =
        activity.getSystemService(NotificationManager::class.java).getNotificationChannel(Channels.CONNECTED)?.importance ==
            NotificationManager.IMPORTANCE_NONE

    private fun openConnectedChannel() {
        start(
            Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName)
                .putExtra(Settings.EXTRA_CHANNEL_ID, Channels.CONNECTED),
        )
    }

    private fun start(intent: Intent): Boolean = try {
        activity.startActivity(intent)
        true
    } catch (_: ActivityNotFoundException) {
        false
    } catch (_: SecurityException) {
        false
    }

    companion object {
        const val REQUEST_NOTIFICATIONS = 1
    }
}

fun dp(context: Context, v: Int) =
    TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), context.resources.displayMetrics).toInt()
