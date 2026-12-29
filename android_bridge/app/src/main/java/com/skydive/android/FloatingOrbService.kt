package com.skydive.android

import android.annotation.SuppressLint
import android.app.Service
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.abs

/**
 * Minimal draggable translucent edge orb using SYSTEM_ALERT_WINDOW.
 * Tapping opens a compact translucent command pill over any app with:
 *   - Mic button (Android SpeechRecognizer)
 *   - Quick text input + Send
 *   - Quick offline chips (`Battery`, `Mute`, `Flashlight`, `Home`)
 *   - Live reply strip
 */
class FloatingOrbService : Service() {

    private var windowManager: WindowManager? = null
    private var orbView: View? = null
    private var sheetView: LinearLayout? = null
    private var replyStrip: TextView? = null
    private var micBtn: Button? = null
    private var speechRecognizer: SpeechRecognizer? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var isListening = false
    private var isSheetOpen = false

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

        val sizePx = dp(52)
        val container = FrameLayout(this)
        val bg = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.parseColor("#CC0D1628"))
            setStroke(dp(2), Color.parseColor("#38BDF8"))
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
            x = dp(16)
            y = dp(220)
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
                        toggleCommandSheet(bg)
                    }
                    true
                }
                else -> false
            }
        }

        orbView = container
        windowManager?.addView(container, params)
    }

    private fun toggleCommandSheet(orbBg: GradientDrawable) {
        if (isSheetOpen) {
            hideCommandSheet()
            orbBg.setStroke(dp(2), Color.parseColor("#64748B"))
            broadcastListening(false)
        } else {
            showCommandSheet()
            orbBg.setStroke(dp(2), Color.parseColor("#22D3EE"))
            broadcastListening(true)
        }
    }

    private fun broadcastListening(active: Boolean) {
        isListening = active
        val broadcast = Intent(ACTION_TOGGLE_STATE).apply {
            setPackage(packageName)
            putExtra("listening", active)
        }
        sendBroadcast(broadcast)
    }

    private fun showCommandSheet() {
        if (sheetView != null) return
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(12)
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                cornerRadius = dp(20).toFloat()
                setColor(Color.parseColor("#E60B1120"))
                setStroke(dp(1), Color.parseColor("#4038BDF8"))
            }
        }

        // Top row: label + close
        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        topRow.addView(
            TextView(this).apply {
                text = "Skydive"
                textSize = 13f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.parseColor("#E0F2FE"))
            },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )
        topRow.addView(
            chipButton("Close", "#1E293B", "#CBD5E1") {
                hideCommandSheet()
                broadcastListening(false)
            }
        )
        card.addView(topRow)

        // Mic + text input row
        val inputRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(8), 0, dp(8))
        }

        val input = EditText(this).apply {
            hint = "Command…"
            setHintTextColor(Color.parseColor("#64748B"))
            setTextColor(Color.WHITE)
            textSize = 13f
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_SEND
            setPadding(dp(10), dp(6), dp(10), dp(6))
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(Color.parseColor("#1E293B"))
            }
        }

        val mic = chipButton("Mic", "#0EA5E9", "#020617") {
            startVoiceCapture()
        }
        micBtn = mic

        val send = chipButton("Go", "#38BDF8", "#020617") {
            val txt = input.text.toString().trim()
            if (txt.isNotEmpty()) {
                input.setText("")
                runCommand(txt)
            }
        }

        input.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEND) {
                val txt = input.text.toString().trim()
                if (txt.isNotEmpty()) {
                    input.setText("")
                    runCommand(txt)
                }
                true
            } else {
                false
            }
        }

        inputRow.addView(mic, LinearLayout.LayoutParams(dp(56), dp(36)).apply { marginEnd = dp(6) })
        inputRow.addView(input, LinearLayout.LayoutParams(0, dp(36), 1f).apply { marginEnd = dp(6) })
        inputRow.addView(send, LinearLayout.LayoutParams(dp(48), dp(36)))
        card.addView(inputRow)

        // Quick offline chips: Battery, Mute, Flashlight, Home
        val chipsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val quickCommands = listOf(
            "Battery" to "battery",
            "Mute" to "mute",
            "Light" to "flashlight",
            "Home" to "home"
        )
        quickCommands.forEachIndexed { idx, (label, cmd) ->
            chipsRow.addView(
                chipButton(label, "#1E293B", "#E2E8F0") { runCommand(cmd) },
                LinearLayout.LayoutParams(0, dp(32), 1f).apply {
                    if (idx < quickCommands.lastIndex) marginEnd = dp(5)
                }
            )
        }
        card.addView(chipsRow)

        // Live reply strip
        val reply = TextView(this).apply {
            text = "Ready offline"
            textSize = 11.5f
            setTextColor(Color.parseColor("#7DD3FC"))
            setPadding(dp(2), dp(8), dp(2), 0)
        }
        replyStrip = reply
        card.addView(reply)

        val widthPx = (resources.displayMetrics.widthPixels - dp(32)).coerceAtMost(dp(340))
        val sheetParams = WindowManager.LayoutParams(
            widthPx,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(96)
        }

        sheetView = card
        isSheetOpen = true
        windowManager?.addView(card, sheetParams)
    }

    private fun hideCommandSheet() {
        stopVoiceCapture()
        sheetView?.let {
            try {
                windowManager?.removeView(it)
            } catch (_: Exception) {
                // Ignore if already detached.
            }
        }
        sheetView = null
        replyStrip = null
        micBtn = null
        isSheetOpen = false
    }

    private fun runCommand(text: String) {
        val result = SkydiveBridgeService.executeLocalCommand(this, text)
        val msg = result.optString("message", result.optString("error", "Done."))
        replyStrip?.text = msg
    }

    private fun startVoiceCapture() {
        mainHandler.post {
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                replyStrip?.text = "Speech recognizer unavailable."
                return@post
            }
            stopVoiceCapture()
            val recognizer = SpeechRecognizer.createSpeechRecognizer(this)
            speechRecognizer = recognizer
            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    replyStrip?.text = "Listening…"
                    micBtn?.text = "…"
                }

                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {
                    micBtn?.text = "Mic"
                }

                override fun onError(error: Int) {
                    micBtn?.text = "Mic"
                    replyStrip?.text = "Didn't catch that (code $error)."
                }

                override fun onResults(results: Bundle?) {
                    micBtn?.text = "Mic"
                    val spoken = results
                        ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        ?.firstOrNull()
                        .orEmpty()
                    if (spoken.isNotEmpty()) {
                        replyStrip?.text = "Heard: $spoken"
                        runCommand(spoken)
                    }
                }

                override fun onPartialResults(partialResults: Bundle?) {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            }
            recognizer.startListening(intent)
        }
    }

    private fun stopVoiceCapture() {
        try {
            speechRecognizer?.stopListening()
            speechRecognizer?.destroy()
        } catch (_: Exception) {
            // Ignore.
        }
        speechRecognizer = null
    }

    private fun chipButton(
        label: String,
        bgHex: String,
        textHex: String,
        onClick: () -> Unit
    ): Button = Button(this).apply {
        text = label
        isAllCaps = false
        textSize = 11f
        typeface = Typeface.DEFAULT_BOLD
        setPadding(0, 0, 0, 0)
        minHeight = 0
        minimumHeight = 0
        setTextColor(Color.parseColor(textHex))
        background = GradientDrawable().apply {
            cornerRadius = dp(16).toFloat()
            setColor(Color.parseColor(bgHex))
        }
        setOnClickListener { onClick() }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onDestroy() {
        isRunning = false
        hideCommandSheet()
        orbView?.let {
            try {
                windowManager?.removeView(it)
            } catch (_: Exception) {
                // Ignore.
            }
        }
        orbView = null
        super.onDestroy()
    }
}
