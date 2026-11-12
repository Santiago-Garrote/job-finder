package dev.jobfinder.phone

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.NotificationManager
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.util.TypedValue
import android.view.LayoutInflater
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes

/**
 * The one-time setup after pairing (PLAN-phone.md, "Why a background service"), as list rows
 * of "icon · what and why · done, or Open". PairActivity walks through it and MainActivity
 * keeps it at hand.
 */
class Setup(private val activity: Activity) {
    /** `hint` and `done` are read again on every refresh: the settings screens report nothing back. */
    private class Step(
        @param:StringRes val title: Int,
        @param:DrawableRes val icon: Int,
        val hint: () -> String,
        val done: () -> Boolean?,
        val go: () -> Unit,
    )

    private val samsung = Build.MANUFACTURER.equals("samsung", ignoreCase = true)
    private fun text(id: Int) = activity.getString(id)

    private val steps = buildList {
        if (Build.VERSION.SDK_INT >= 33) {
            add(Step(R.string.setup_notifications, R.drawable.ic_notifications, { text(R.string.setup_notifications_hint) }, ::notificationsAllowed, ::askNotifications))
        }
        add(Step(R.string.setup_battery, R.drawable.ic_battery, { text(R.string.setup_battery_hint) }, ::batteryExempt, ::askBattery))
        if (samsung) {
            // One UI leaves apps that are already exempt from battery optimisation out of its
            // "Never sleeping apps" picker: they're never put to sleep anyway.
            add(
                Step(
                    R.string.setup_samsung_sleep,
                    R.drawable.ic_sleep,
                    { text(if (batteryExempt()) R.string.setup_samsung_sleep_covered else R.string.setup_samsung_sleep_hint) },
                    { if (batteryExempt()) true else null },
                    ::openSamsungBattery,
                ),
            )
        }
        add(
            Step(
                R.string.setup_bubbles,
                R.drawable.ic_bubbles,
                { text(R.string.setup_bubbles_hint) + if (samsung) "\n" + text(R.string.setup_bubbles_samsung) else "" },
                ::bubblesAllowed,
                ::openBubbles,
            ),
        )
        add(Step(R.string.setup_connected, R.drawable.ic_visibility_off, { text(R.string.setup_connected_hint) }, ::connectedChannelOff, ::openConnectedChannel))
    }

    private class Row(val step: Step, val hint: TextView, val done: ImageView, val open: View)

    private val rows = mutableListOf<Row>()

    /** Steps done, of all of them, as of the last refresh. */
    var doneCount = 0
        private set
    val total get() = steps.size

    /** Told after every refresh (to update a progress line). */
    var onRefresh: (() -> Unit)? = null

    fun view(context: Context): View = LinearLayout(context).apply {
        orientation = LinearLayout.VERTICAL
        val inflater = LayoutInflater.from(context)
        for (s in steps) {
            val row = inflater.inflate(R.layout.item_setup, this, false)
            row.findViewById<ImageView>(R.id.setup_icon).setImageResource(s.icon)
            row.findViewById<TextView>(R.id.setup_title).setText(s.title)
            val open = row.findViewById<View>(R.id.setup_open)
            open.setOnClickListener { s.go() }
            // A done step's row still opens its settings, to look or undo.
            row.setOnClickListener { s.go() }
            rows += Row(s, row.findViewById(R.id.setup_hint), row.findViewById(R.id.setup_done), open)
            addView(row)
        }
        refresh()
    }

    /** Call from onResume: the settings screens report nothing back. */
    fun refresh() {
        var done = 0
        for (r in rows) {
            val isDone = r.step.done() == true
            if (isDone) done++
            r.hint.text = r.step.hint()
            r.done.visibility = if (isDone) View.VISIBLE else View.GONE
            r.open.visibility = if (isDone) View.GONE else View.VISIBLE
        }
        doneCount = done
        onRefresh?.invoke()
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
        // One UI's Battery page (its "Background usage limits" is on it); else Android's battery settings.
        val ok = start(Intent().setComponent(ComponentName("com.samsung.android.lool", "com.samsung.android.sm.battery.ui.BatteryActivity")))
        if (!ok && !start(Intent(Intent.ACTION_POWER_USAGE_SUMMARY))) {
            start(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
        }
    }

    /** Bubbles for every conversation of this app (Android 11: allowed at all). */
    @Suppress("DEPRECATION")
    private fun bubblesAllowed(): Boolean {
        val nm = activity.getSystemService(NotificationManager::class.java)
        return if (Build.VERSION.SDK_INT >= 31) nm.bubblePreference == NotificationManager.BUBBLE_PREFERENCE_ALL else nm.areBubblesAllowed()
    }

    private fun openBubbles() {
        val ok = start(Intent(Settings.ACTION_APP_NOTIFICATION_BUBBLE_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
        if (!ok) start(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, activity.packageName))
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
