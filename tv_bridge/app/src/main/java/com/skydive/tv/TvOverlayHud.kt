package com.skydive.tv

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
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
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Minimal, non-focusable bottom-right frosted pill overlay for Android TV / Google TV.
 * Displays Ready / Listening... / Thinking... / short reply without interrupting video
 * playback or stealing D-pad focus from YouTube, Netflix, or Home.
 */
class TvOverlayHud : Service() {

    private var windowManager: WindowManager? = null
    private var rootPill: LinearLayout? = null
    private var statusDot: View? = null
    private var statusText: TextView? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var autoHideRunnable: Runnable? = null
    private var dotPulseAnimator: ObjectAnimator? = null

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
        updateHud("ready", "Ready")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        stopDotPulse()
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
                setColor(Color.parseColor("#D909101D"))
                setStroke((1 * density).toInt().coerceAtLeast(1), Color.parseColor("#5538BDF8"))
            }
            elevation = 10 * density
            alpha = 0.94f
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
            text = "Ready"
            textSize = 14f
            setTextColor(Color.parseColor("#F1F5F9"))
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            maxWidth = (320 * density).toInt()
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
            val normalized = state.lowercase()
            val dotBg = statusDot?.background as? GradientDrawable
            val pillBg = pill.background as? GradientDrawable
            val density = resources.displayMetrics.density

            val (dotHex, strokeHex, defaultText) = when (normalized) {
                "wake_word" -> Triple("#38BDF8", "#6638BDF8", "Wake Word Ready")
                "listening" -> Triple("#22D3EE", "#9922D3EE", "Listening...")
                "thinking", "working" -> Triple("#818CF8", "#88818CF8", "Thinking...")
                "speaking" -> Triple("#34D399", "#7734D399", "Speaking")
                "error" -> Triple("#FB7185", "#88FB7185", "Error")
                "hidden", "sleeping" -> Triple("#475569", "#33475569", "")
                else -> Triple("#38BDF8", "#5538BDF8", "Ready")
            }

            dotBg?.setColor(Color.parseColor(dotHex))
            pillBg?.setStroke((1 * density).toInt().coerceAtLeast(1), Color.parseColor(strokeHex))
            val trimmed = text.trim()
            val display = if (trimmed.isNotEmpty()) trimmed.take(72) else defaultText
            statusText?.text = display.ifBlank { "Ready" }

            if (normalized == "listening" || normalized == "thinking" || normalized == "working") {
                startDotPulse()
            } else {
                stopDotPulse()
            }

            autoHideRunnable?.let { mainHandler.removeCallbacks(it) }
            if (normalized == "hidden" || normalized == "sleeping") {
                pill.animate().alpha(0f).setDuration(220).start()
            } else {
                pill.animate().alpha(0.95f).setDuration(180).start()
                if (normalized != "listening" && normalized != "thinking" &&
                    normalized != "working" && normalized != "wake_word"
                ) {
                    val hide = Runnable {
                        pill.animate().alpha(0.58f).setDuration(350).start()
                    }
                    autoHideRunnable = hide
                    mainHandler.postDelayed(hide, 4200L)
                } else if (normalized == "wake_word") {
                    val dim = Runnable {
                        pill.animate().alpha(0.76f).setDuration(350).start()
                    }
                    autoHideRunnable = dim
                    mainHandler.postDelayed(dim, 3200L)
                }
            }
        }
    }

    private fun startDotPulse() {
        val dot = statusDot ?: return
        if (dotPulseAnimator?.isRunning == true) return
        dotPulseAnimator = ObjectAnimator.ofFloat(dot, "alpha", 1f, 0.3f).apply {
            duration = 650L
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
            start()
        }
    }

    private fun stopDotPulse() {
        dotPulseAnimator?.cancel()
        dotPulseAnimator = null
        statusDot?.alpha = 1f
    }
}
