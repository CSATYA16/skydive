package com.skydive.tv

import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Minimal, non-focusable bottom-corner pill overlay for Android TV / Google TV.
 * Displays listening / speaking / status state without interrupting video playback
 * or stealing D-pad focus from the remote.
 */
class TvOverlayHud : Service() {

    private var windowManager: WindowManager? = null
    private var rootPill: LinearLayout? = null
    private var statusDot: View? = null
    private var statusText: TextView? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var autoHideRunnable: Runnable? = null

    companion object {
        const val ACTION_UPDATE_HUD = "com.skydive.tv.UPDATE_HUD"
        const val EXTRA_STATE = "state"
        const val EXTRA_TEXT = "text"

        @Volatile
        var isRunning: Boolean = false
            private set

        fun postState(context: Context, state: String, text: String) {
            val intent = Intent(ACTION_UPDATE_HUD).apply {
                setPackage(context.packageName)
                putExtra(EXTRA_STATE, state)
                putExtra(EXTRA_TEXT, text)
            }
            context.sendBroadcast(intent)
        }
    }

    private val hudReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == ACTION_UPDATE_HUD) {
                val state = intent.getStringExtra(EXTRA_STATE) ?: "idle"
                val text = intent.getStringExtra(EXTRA_TEXT) ?: "Skydive Ready"
                updateHud(state, text)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager

        val filter = IntentFilter(ACTION_UPDATE_HUD)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(hudReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(hudReceiver, filter)
        }

        createPillView()
        updateHud("idle", "Skydive TV Ready")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        autoHideRunnable?.let { mainHandler.removeCallbacks(it) }
        try {
            unregisterReceiver(hudReceiver)
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            rootPill?.let { windowManager?.removeView(it) }
        } catch (_: Exception) {
            // Ignore.
        }
        rootPill = null
        super.onDestroy()
    }

    private fun createPillView() {
        val density = resources.displayMetrics.density
        val padH = (16 * density).toInt()
        val padV = (10 * density).toInt()
        val dotSize = (10 * density).toInt()

        val pill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(padH, padV, padH, padV)
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 999f
                setColor(Color.parseColor("#CC0A101D"))
                setStroke((1 * density).toInt().coerceAtLeast(1), Color.parseColor("#4438BDF8"))
            }
            alpha = 0.92f
        }

        val dot = View(this).apply {
            layoutParams = LinearLayout.LayoutParams(dotSize, dotSize).apply {
                marginEnd = (10 * density).toInt()
            }
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#38BDF8"))
            }
        }

        val label = TextView(this).apply {
            text = "Skydive TV"
            textSize = 14f
            setTextColor(Color.parseColor("#F1F5F9"))
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
        }

        pill.addView(dot)
        pill.addView(label)

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.BOTTOM or Gravity.END
            x = (28 * density).toInt()
            y = (24 * density).toInt()
        }

        try {
            windowManager?.addView(pill, params)
            rootPill = pill
            statusDot = dot
            statusText = label
        } catch (_: Exception) {
            // Overlay permission may have been revoked.
            stopSelf()
        }
    }

    private fun updateHud(state: String, text: String) {
        mainHandler.post {
            val pill = rootPill ?: return@post
            val dotBg = statusDot?.background as? GradientDrawable
            val colorHex = when (state.lowercase()) {
                "listening" -> "#22D3EE"
                "speaking", "working" -> "#818CF8"
                "error" -> "#FB7185"
                "hidden", "sleeping" -> "#475569"
                else -> "#38BDF8"
            }
            dotBg?.setColor(Color.parseColor(colorHex))
            statusText?.text = text.ifBlank { "Skydive TV" }

            autoHideRunnable?.let { mainHandler.removeCallbacks(it) }
            if (state.lowercase() == "hidden" || state.lowercase() == "sleeping") {
                pill.animate().alpha(0f).setDuration(220).start()
            } else {
                pill.animate().alpha(0.92f).setDuration(180).start()
                if (state.lowercase() != "listening" && state.lowercase() != "working") {
                    val hide = Runnable {
                        pill.animate().alpha(0.45f).setDuration(350).start()
                    }
                    autoHideRunnable = hide
                    mainHandler.postDelayed(hide, 3500L)
                }
            }
        }
    }
}
