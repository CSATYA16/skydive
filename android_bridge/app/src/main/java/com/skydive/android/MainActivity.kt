package com.skydive.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.Gravity
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

/**
 * Clean dark-obsidian onboarding screen displaying live permission statuses
 * and deep links for Accessibility, Overlay, and Notifications.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var a11yStatus: TextView
    private lateinit var overlayStatus: TextView
    private lateinit var notifStatus: TextView
    private lateinit var bridgeStatus: TextView

    private val requestNotifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        refreshStatuses()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val root = ScrollView(this).apply {
            setBackgroundColor(Color.parseColor("#06080F"))
        }

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(24)
            setPadding(pad, dp(48), pad, dp(32))
        }

        content.addView(
            TextView(this).apply {
                text = "Skydive Android"
                textSize = 26f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.WHITE)
            }
        )

        content.addView(
            TextView(this).apply {
                text = "Phase 1 local bridge · ws://127.0.0.1:8765"
                textSize = 13f
                setTextColor(Color.parseColor("#94A3B8"))
                setPadding(0, dp(4), 0, dp(24))
            }
        )

        // 1. Accessibility permission card
        a11yStatus = statusText()
        content.addView(
            buildPermissionCard(
                title = "Accessibility Service",
                subtitle = "Reads UI nodes & executes click, scroll, Home, Back.",
                statusView = a11yStatus,
                buttonLabel = "Open Settings"
            ) {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        )

        // 2. Overlay permission card
        overlayStatus = statusText()
        content.addView(
            buildPermissionCard(
                title = "Floating Edge Orb",
                subtitle = "SYSTEM_ALERT_WINDOW to toggle listening over any app.",
                statusView = overlayStatus,
                buttonLabel = "Grant Overlay"
            ) {
                val intent = Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
                startActivity(intent)
            }
        )

        // 3. Notifications permission card
        notifStatus = statusText()
        content.addView(
            buildPermissionCard(
                title = "Notifications",
                subtitle = "Keeps the foreground bridge service visible & active.",
                statusView = notifStatus,
                buttonLabel = "Allow"
            ) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    requestNotifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                } else {
                    startActivity(
                        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                            putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                        }
                    )
                }
            }
        )

        // Bridge + Orb controls
        bridgeStatus = TextView(this).apply {
            textSize = 13f
            setTextColor(Color.parseColor("#38BDF8"))
            setPadding(0, dp(16), 0, dp(12))
        }
        content.addView(bridgeStatus)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val startBridgeBtn = styledButton("Start Bridge", "#38BDF8", "#020617").apply {
            setOnClickListener {
                ContextCompat.startForegroundService(
                    this@MainActivity,
                    Intent(this@MainActivity, SkydiveBridgeService::class.java)
                )
                if (Settings.canDrawOverlays(this@MainActivity)) {
                    startService(Intent(this@MainActivity, FloatingOrbService::class.java))
                }
                refreshStatuses()
            }
        }

        val stopBridgeBtn = styledButton("Stop", "#1E293B", "#F8FAFC").apply {
            setOnClickListener {
                stopService(Intent(this@MainActivity, SkydiveBridgeService::class.java))
                stopService(Intent(this@MainActivity, FloatingOrbService::class.java))
                refreshStatuses()
            }
        }

        btnRow.addView(startBridgeBtn, LinearLayout.LayoutParams(0, dp(46), 1f).apply { marginEnd = dp(8) })
        btnRow.addView(stopBridgeBtn, LinearLayout.LayoutParams(dp(110), dp(46)))
        content.addView(btnRow)

        root.addView(content)
        setContentView(root)
    }

    override fun onResume() {
        super.onResume()
        refreshStatuses()
    }

    private fun refreshStatuses() {
        val a11yOk = SkydiveAccessibilityService.isConnected()
        val overlayOk = Settings.canDrawOverlays(this)
        val notifOk = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }

        applyBadge(a11yStatus, a11yOk)
        applyBadge(overlayStatus, overlayOk)
        applyBadge(notifStatus, notifOk)

        bridgeStatus.text = when {
            SkydiveBridgeService.isRunning && FloatingOrbService.isRunning -> "Bridge & Floating Orb running"
            SkydiveBridgeService.isRunning -> "Bridge running (grant Overlay for orb)"
            else -> "Bridge stopped"
        }
    }

    private fun applyBadge(view: TextView, granted: Boolean) {
        view.text = if (granted) "GRANTED" else "NEEDED"
        view.setTextColor(Color.parseColor(if (granted) "#34D399" else "#FBBF24"))
    }

    private fun statusText(): TextView = TextView(this).apply {
        textSize = 11f
        typeface = Typeface.DEFAULT_BOLD
    }

    private fun buildPermissionCard(
        title: String,
        subtitle: String,
        statusView: TextView,
        buttonLabel: String,
        onClick: () -> Unit
    ): LinearLayout {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(16)
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                cornerRadius = dp(18).toFloat()
                setColor(Color.parseColor("#111827"))
                setStroke(dp(1), Color.parseColor("#24324B"))
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                bottomMargin = dp(12)
            }
        }

        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        header.addView(
            TextView(this).apply {
                text = title
                textSize = 15f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.WHITE)
            },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )
        header.addView(statusView)
        card.addView(header)

        card.addView(
            TextView(this).apply {
                text = subtitle
                textSize = 12f
                setTextColor(Color.parseColor("#94A3B8"))
                setPadding(0, dp(4), 0, dp(12))
            }
        )

        card.addView(
            styledButton(buttonLabel, "#1E293B", "#E2E8F0").apply {
                setOnClickListener { onClick() }
            },
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(40))
        )
        return card
    }

    private fun styledButton(label: String, bgHex: String, textHex: String): Button =
        Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 13f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor(textHex))
            background = GradientDrawable().apply {
                cornerRadius = dp(24).toFloat()
                setColor(Color.parseColor(bgHex))
            }
        }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
