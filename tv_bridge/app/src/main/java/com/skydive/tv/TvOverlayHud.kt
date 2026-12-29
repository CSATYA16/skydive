package com.skydive.tv

import android.animation.AnimatorSet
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
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Sleek floating Skydive Logo Orb overlay (TYPE_APPLICATION_OVERLAY).
 * Non-focusable and non-touchable so it never steals D-pad focus over YouTube, Netflix, or Home.
 * Expands a compact frosted reply pill to the left of the Orb while active, then auto-collapses
 * back down to just the clean circular Skydive Logo Orb after ~3 seconds.
 */
class TvOverlayHud : Service() {

    private var windowManager: WindowManager? = null
    private var rootContainer: LinearLayout? = null
    private var pillView: LinearLayout? = null
    private var pillDot: View? = null
    private var pillText: TextView? = null
    private var orbOuterRing: View? = null
    private var orbBadge: FrameLayout? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    private var autoCollapseRunnable: Runnable? = null
    private var orbAnimSet: AnimatorSet? = null
    private var spinAnimator: ObjectAnimator? = null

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
                val text = intent.getStringExtra(EXTRA_TEXT) ?: "Ready"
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

        createOrbView()
        updateHud("idle", "Ready")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        stopOrbAnimations()
        autoCollapseRunnable?.let { mainHandler.removeCallbacks(it) }
        try {
            unregisterReceiver(hudReceiver)
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            rootContainer?.let { windowManager?.removeView(it) }
        } catch (_: Exception) {
            // Ignore.
        }
        rootContainer = null
        super.onDestroy()
    }

    private fun createOrbView() {
        val d = resources.displayMetrics.density

        val container = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL or Gravity.END
            clipChildren = false
            clipToPadding = false
        }

        // Expanding frosted reply pill (to the left of the anchored Orb).
        val pill = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((14 * d).toInt(), (8 * d).toInt(), (14 * d).toInt(), (8 * d).toInt())
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 999f
                setColor(Color.parseColor("#E0080F1E"))
                setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#6638BDF8"))
            }
            elevation = 8 * d
            visibility = View.GONE
            alpha = 0f
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                marginEnd = (10 * d).toInt()
            }
        }

        val dot = View(this).apply {
            val sz = (8 * d).toInt()
            layoutParams = LinearLayout.LayoutParams(sz, sz).apply {
                marginEnd = (8 * d).toInt()
            }
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#38BDF8"))
            }
        }
        val label = TextView(this).apply {
            text = "Ready"
            textSize = 13f
            setTextColor(Color.parseColor("#F1F5F9"))
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            maxWidth = (280 * d).toInt()
        }
        pill.addView(dot)
        pill.addView(label)

        // Anchored bottom-right Skydive Logo Orb.
        val orbFrame = FrameLayout(this).apply {
            val sz = (60 * d).toInt()
            layoutParams = LinearLayout.LayoutParams(sz, sz)
            clipChildren = false
            clipToPadding = false
        }

        val outerRing = View(this).apply {
            val sz = (56 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#1838BDF8"))
                setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor("#9938BDF8"))
            }
        }

        val badge = FrameLayout(this).apply {
            val sz = (44 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#E6070D19"))
                setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#55E0F2FE"))
            }
            elevation = 10 * d
        }

        val logo = ImageView(this).apply {
            val sz = (36 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            setImageResource(R.drawable.ic_skydive_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
        }
        badge.addView(logo)
        orbFrame.addView(outerRing)
        orbFrame.addView(badge)

        container.addView(pill)
        container.addView(orbFrame)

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
            x = (28 * d).toInt()
            y = (22 * d).toInt()
        }

        try {
            windowManager?.addView(container, params)
            rootContainer = container
            pillView = pill
            pillDot = dot
            pillText = label
            orbOuterRing = outerRing
            orbBadge = badge
        } catch (_: Exception) {
            stopSelf()
        }
    }

    private fun updateHud(state: String, text: String) {
        mainHandler.post {
            val container = rootContainer ?: return@post
            val pill = pillView ?: return@post
            val ring = orbOuterRing ?: return@post
            val d = resources.displayMetrics.density
            val norm = state.lowercase()

            if (norm == "hidden" || norm == "sleeping") {
                stopOrbAnimations()
                autoCollapseRunnable?.let { mainHandler.removeCallbacks(it) }
                container.animate().alpha(0f).setDuration(220).start()
                return@post
            }

            container.animate().alpha(1f).setDuration(180).start()

            val (accentHex, fillHex, strokeHex, defaultText, showPill, autoCollapse) = when (norm) {
                "wake_word" -> HudStyle("#38BDF8", "#1F38BDF8", "#8838BDF8", "Wake Word", false, true)
                "listening" -> HudStyle("#22D3EE", "#3822D3EE", "#CC22D3EE", "Listening...", true, false)
                "thinking", "working" -> HudStyle("#818CF8", "#30818CF8", "#BB818CF8", "Thinking...", true, false)
                "speaking" -> HudStyle("#34D399", "#2A34D399", "#AA34D399", "Speaking...", true, true)
                "error" -> HudStyle("#FB7185", "#2CFB7185", "#BBFB7185", "Error", true, true)
                else -> HudStyle("#38BDF8", "#1238BDF8", "#5538BDF8", "Ready", false, true)
            }

            (ring.background as? GradientDrawable)?.apply {
                setColor(Color.parseColor(fillHex))
                setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor(strokeHex))
            }
            (pillDot?.background as? GradientDrawable)?.setColor(Color.parseColor(accentHex))
            (pill.background as? GradientDrawable)?.setStroke(
                (1 * d).toInt().coerceAtLeast(1),
                Color.parseColor(strokeHex)
            )

            // Apply state-specific ring animation.
            applyRingAnimation(norm)

            autoCollapseRunnable?.let { mainHandler.removeCallbacks(it) }
            val trimmed = text.trim()
            val display = if (trimmed.isNotEmpty()) trimmed.take(64) else defaultText
            val shouldExpand = showPill || (trimmed.isNotEmpty() && !trimmed.equals("Ready", ignoreCase = true) && !trimmed.equals("Wake Word Ready", ignoreCase = true))

            if (shouldExpand && display.isNotEmpty()) {
                pillText?.text = display
                if (pill.visibility != View.VISIBLE) {
                    pill.visibility = View.VISIBLE
                    pill.alpha = 0f
                    pill.translationX = 16 * d
                }
                pill.animate().alpha(1f).translationX(0f).setDuration(200).start()
                if (autoCollapse) {
                    val collapse = Runnable {
                        collapsePill(pill, d)
                    }
                    autoCollapseRunnable = collapse
                    mainHandler.postDelayed(collapse, 3000L)
                }
            } else {
                collapsePill(pill, d)
            }
        }
    }

    private fun collapsePill(pill: LinearLayout, d: Float) {
        if (pill.visibility != View.VISIBLE) return
        pill.animate()
            .alpha(0f)
            .translationX(12 * d)
            .setDuration(200)
            .withEndAction { pill.visibility = View.GONE }
            .start()
    }

    private fun applyRingAnimation(norm: String) {
        stopOrbAnimations()
        val ring = orbOuterRing ?: return
        val badge = orbBadge ?: return

        when (norm) {
            "listening" -> {
                orbAnimSet = AnimatorSet().apply {
                    playTogether(
                        pulse(ring, "scaleX", 1f, 1.24f, 620L),
                        pulse(ring, "scaleY", 1f, 1.24f, 620L),
                        pulse(ring, "alpha", 1f, 0.35f, 620L)
                    )
                    start()
                }
            }
            "thinking", "working" -> {
                spinAnimator = ObjectAnimator.ofFloat(ring, "rotation", 0f, 360f).apply {
                    duration = 1200L
                    repeatCount = ValueAnimator.INFINITE
                    interpolator = LinearInterpolator()
                    start()
                }
                orbAnimSet = AnimatorSet().apply {
                    playTogether(
                        pulse(ring, "scaleX", 1f, 1.14f, 560L),
                        pulse(ring, "scaleY", 1f, 1.14f, 560L)
                    )
                    start()
                }
            }
            "speaking" -> {
                orbAnimSet = AnimatorSet().apply {
                    playTogether(
                        pulse(ring, "scaleX", 1f, 1.15f, 700L),
                        pulse(ring, "scaleY", 1f, 1.15f, 700L),
                        pulse(badge, "scaleX", 1f, 1.05f, 700L),
                        pulse(badge, "scaleY", 1f, 1.05f, 700L)
                    )
                    start()
                }
            }
            "wake_word" -> {
                orbAnimSet = AnimatorSet().apply {
                    playTogether(
                        pulse(ring, "scaleX", 1f, 1.09f, 2100L),
                        pulse(ring, "scaleY", 1f, 1.09f, 2100L),
                        pulse(ring, "alpha", 0.9f, 0.45f, 2100L)
                    )
                    start()
                }
            }
            "error" -> {
                orbAnimSet = AnimatorSet().apply {
                    playTogether(
                        pulse(ring, "alpha", 1f, 0.35f, 450L)
                    )
                    start()
                }
            }
            else -> {
                ring.scaleX = 1f
                ring.scaleY = 1f
                ring.alpha = 0.72f
                badge.scaleX = 1f
                badge.scaleY = 1f
            }
        }
    }

    private fun pulse(view: View, prop: String, from: Float, to: Float, durationMs: Long): ObjectAnimator {
        return ObjectAnimator.ofFloat(view, prop, from, to).apply {
            duration = durationMs
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        }
    }

    private fun stopOrbAnimations() {
        orbAnimSet?.cancel()
        orbAnimSet = null
        spinAnimator?.cancel()
        spinAnimator = null
        orbOuterRing?.rotation = 0f
    }

    private data class HudStyle(
        val accentHex: String,
        val fillHex: String,
        val strokeHex: String,
        val defaultText: String,
        val showPill: Boolean,
        val autoCollapse: Boolean
    )
}
