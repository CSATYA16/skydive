package com.skydive.tv

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

/**
 * D-pad-friendly dark obsidian TV setup screen for Skydive on Android TV / Google TV.
 * Highlights focused controls with a crisp cyan border for TV remote navigation.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var accBadge: TextView
    private lateinit var overlayBadge: TextView
    private lateinit var notifBadge: TextView
    private lateinit var bridgeStatusText: TextView
    private lateinit var testReplyText: TextView
    private lateinit var startStopButton: Button

    private val notifLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        refreshStatuses()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(buildTvUi())
        refreshStatuses()
    }

    override fun onResume() {
        super.onResume()
        refreshStatuses()
    }

    private fun buildTvUi(): View {
        val d = resources.displayMetrics.density
        val padX = (40 * d).toInt()
        val padY = (28 * d).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#06080F"))
            setPadding(padX, padY, padX, padY)
        }

        // Header
        val title = TextView(this).apply {
            text = "Skydive TV"
            textSize = 30f
            setTextColor(Color.parseColor("#F8FAFC"))
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
        }
        val subtitle = TextView(this).apply {
            text = "Google TV / Android TV Bridge · ws://127.0.0.1:${SkydiveTvService.PORT}"
            textSize = 15f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, (4 * d).toInt(), 0, (18 * d).toInt())
        }
        root.addView(title)
        root.addView(subtitle)

        // Bridge Control Row
        val controlCard = makeCard().apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = (14 * d).toInt() }
        }
        bridgeStatusText = TextView(this).apply {
            text = "Bridge Stopped"
            textSize = 16f
            setTextColor(Color.parseColor("#E2E8F0"))
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        startStopButton = makeTvButton("Start Bridge", "#0284C7") {
            toggleBridge()
        }
        controlCard.addView(bridgeStatusText)
        controlCard.addView(startStopButton)
        root.addView(controlCard)

        // Permission Status Cards
        val permRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = (16 * d).toInt() }
        }

        accBadge = TextView(this)
        overlayBadge = TextView(this)
        notifBadge = TextView(this)

        permRow.addView(
            makePermissionCard("Accessibility", "Active app & D-pad actions", accBadge, "Open") {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = (12 * d).toInt()
            }
        )
        permRow.addView(
            makePermissionCard("Overlay HUD", "Corner status pill over video", overlayBadge, "Grant") {
                val intent = Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
                startActivity(intent)
            },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = (12 * d).toInt()
            }
        )
        permRow.addView(
            makePermissionCard("Notifications", "Keep bridge alive on TV", notifBadge, "Allow") {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )
        root.addView(permRow)

        // Quick Local Command Test Row
        val testCard = makeCard().apply {
            orientation = LinearLayout.VERTICAL
        }
        val testHeader = TextView(this).apply {
            text = "Quick Local Command Test (Zero Cloud)"
            textSize = 15f
            setTextColor(Color.parseColor("#CBD5E1"))
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setPadding(0, 0, 0, (10 * d).toInt())
        }
        testCard.addView(testHeader)

        val chipRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val commands = listOf(
            "Play/Pause" to "toggle playback",
            "Skip 30s" to "skip 30s",
            "Mute" to "mute",
            "Vol +" to "volume up",
            "YouTube" to "open youtube",
            "Home" to "go home"
        )
        commands.forEachIndexed { idx, (label, cmd) ->
            val btn = makeTvButton(label, "#1E293B") {
                val res = SkydiveTvService.executeLocalCommand(this, cmd)
                testReplyText.text = res.optString("message", "Done")
            }
            chipRow.addView(
                btn,
                LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (idx < commands.lastIndex) marginEnd = (10 * d).toInt()
                }
            )
        }
        testCard.addView(chipRow)

        testReplyText = TextView(this).apply {
            text = "Use the TV remote D-pad to test any command above."
            textSize = 14f
            setTextColor(Color.parseColor("#38BDF8"))
            setPadding(0, (12 * d).toInt(), 0, 0)
        }
        testCard.addView(testReplyText)
        root.addView(testCard)

        return ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.parseColor("#06080F"))
            addView(root)
        }
    }

    private fun makeCard(): LinearLayout {
        val d = resources.displayMetrics.density
        return LinearLayout(this).apply {
            val pad = (16 * d).toInt()
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 16 * d
                setColor(Color.parseColor("#101727"))
                setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#24324B"))
            }
        }
    }

    private fun makePermissionCard(
        title: String,
        desc: String,
        badge: TextView,
        actionLabel: String,
        onClick: () -> Unit
    ): LinearLayout {
        val d = resources.displayMetrics.density
        return makeCard().apply {
            orientation = LinearLayout.VERTICAL
            val top = LinearLayout(context).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
            }
            val titleView = TextView(context).apply {
                text = title
                textSize = 16f
                setTextColor(Color.parseColor("#F1F5F9"))
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            }
            badge.textSize = 11f
            badge.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            badge.setPadding((8 * d).toInt(), (3 * d).toInt(), (8 * d).toInt(), (3 * d).toInt())
            top.addView(titleView)
            top.addView(badge)

            val descView = TextView(context).apply {
                text = desc
                textSize = 13f
                setTextColor(Color.parseColor("#94A3B8"))
                setPadding(0, (6 * d).toInt(), 0, (12 * d).toInt())
            }
            addView(top)
            addView(descView)
            addView(makeTvButton(actionLabel, "#1E293B", onClick))
        }
    }

    private fun makeTvButton(label: String, baseColorHex: String, onClick: () -> Unit): Button {
        val d = resources.displayMetrics.density
        val normalBg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 10 * d
            setColor(Color.parseColor(baseColorHex))
            setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#334155"))
        }
        val focusedBg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 10 * d
            setColor(Color.parseColor("#0EA5E9"))
            setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor("#E0F2FE"))
        }
        val states = StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), focusedBg)
            addState(intArrayOf(android.R.attr.state_selected), focusedBg)
            addState(intArrayOf(android.R.attr.state_pressed), focusedBg)
            addState(intArrayOf(), normalBg)
        }
        return Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 14f
            setTextColor(Color.parseColor("#F8FAFC"))
            background = states
            isFocusable = true
            isFocusableInTouchMode = true
            setPadding((18 * d).toInt(), (10 * d).toInt(), (18 * d).toInt(), (10 * d).toInt())
            setOnClickListener { onClick() }
        }
    }

    private fun toggleBridge() {
        val serviceIntent = Intent(this, SkydiveTvService::class.java)
        val overlayIntent = Intent(this, TvOverlayHud::class.java)
        if (SkydiveTvService.isRunning) {
            stopService(serviceIntent)
            stopService(overlayIntent)
        } else {
            ContextCompat.startForegroundService(this, serviceIntent)
            if (Settings.canDrawOverlays(this)) {
                startService(overlayIntent)
            }
        }
        window.decorView.postDelayed({ refreshStatuses() }, 250L)
    }

    private fun refreshStatuses() {
        val accOk = isAccessibilityEnabled()
        val overlayOk = Settings.canDrawOverlays(this)
        val notifOk = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }

        styleBadge(accBadge, accOk)
        styleBadge(overlayBadge, overlayOk)
        styleBadge(notifBadge, notifOk)

        if (SkydiveTvService.isRunning) {
            bridgeStatusText.text = "Bridge Running · ws://127.0.0.1:${SkydiveTvService.PORT}"
            startStopButton.text = "Stop Bridge"
        } else {
            bridgeStatusText.text = "Bridge Stopped"
            startStopButton.text = "Start Bridge"
        }
    }

    private fun styleBadge(badge: TextView, granted: Boolean) {
        val d = resources.displayMetrics.density
        badge.text = if (granted) "GRANTED" else "NEEDED"
        badge.setTextColor(Color.parseColor(if (granted) "#34D399" else "#FBBF24"))
        badge.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.parseColor(if (granted) "#1A10B981" else "#1AF59E0B"))
        }
    }

    private fun isAccessibilityEnabled(): Boolean {
        val am = getSystemService(ACCESSIBILITY_SERVICE) as AccessibilityManager
        val enabled = am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
        return enabled.any { it.resolveInfo.serviceInfo.packageName == packageName }
    }
}
