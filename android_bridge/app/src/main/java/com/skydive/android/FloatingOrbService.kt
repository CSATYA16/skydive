package com.skydive.android

import android.annotation.SuppressLint
import android.app.Service
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import kotlin.math.abs

/**
 * Minimal draggable translucent edge orb using SYSTEM_ALERT_WINDOW.
 * Tap to toggle listening/idle state and notify SkydiveBridgeService.
 */
class FloatingOrbService : Service() {

    private var windowManager: WindowManager? = null
    private var orbView: View? = null
    private var isListening = false

    companion object {
        const val ACTION_TOGGLE_STATE = "com.skydive.android.TOGGLE_ORB_STATE"
        @Volatile
        var isRunning: Boolean = false
            private set
    }

    override fun onBind(intent: Intent?): IBinder? = null

    @SuppressLint("ClickableViewAccessibility")
    override fun onCreate() {
        super.onCreate()
        isRunning = true
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager

        val sizePx = (52 * resources.displayMetrics.density).toInt()
        val container = FrameLayout(this)
        val bg = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.parseColor("#CC0D1628"))
            setStroke((2.5f * resources.displayMetrics.density).toInt(), Color.parseColor("#38BDF8"))
        }
        container.background = bg

        val params = WindowManager.LayoutParams(
            sizePx,
            sizePx,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = (16 * resources.displayMetrics.density).toInt()
            y = (220 * resources.displayMetrics.density).toInt()
        }

        var startX = 0
        var startY = 0
        var touchX = 0f
        var touchY = 0f
        var dragged = false

        container.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    startX = params.x
                    startY = params.y
                    touchX = event.rawX
                    touchY = event.rawY
                    dragged = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (touchX - event.rawX).toInt()
                    val dy = (event.rawY - touchY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) dragged = true
                    params.x = (startX + dx).coerceAtLeast(0)
                    params.y = (startY + dy).coerceAtLeast(0)
                    windowManager?.updateViewLayout(container, params)
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!dragged) {
                        isListening = !isListening
                        val ringColor = if (isListening) "#22D3EE" else "#64748B"
                        bg.setStroke(
                            (2.5f * resources.displayMetrics.density).toInt(),
                            Color.parseColor(ringColor)
                        )
                        val broadcast = Intent(ACTION_TOGGLE_STATE).apply {
                            setPackage(packageName)
                            putExtra("listening", isListening)
                        }
                        sendBroadcast(broadcast)
                    }
                    true
                }
                else -> false
            }
        }

        orbView = container
        windowManager?.addView(container, params)
    }

    override fun onDestroy() {
        isRunning = false
        orbView?.let {
            try {
                windowManager?.removeView(it)
            } catch (_: Exception) {
                // Ignore if already detached.
            }
        }
        orbView = null
        super.onDestroy()
    }
}
