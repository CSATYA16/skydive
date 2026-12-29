package com.skydive.tv

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.StateListDrawable
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.animation.LinearInterpolator
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import java.util.Locale

/**
 * Clean 1080p (960dp x 540dp) Obsidian TV UI for Skydive TV with zero clipping.
 *  - Primary voice input uses RecognizerIntent.ACTION_RECOGNIZE_SPEECH (Katniss / BT remote mic).
 *  - Single source of truth for Wake Word toggle, Orb state, and transcript label.
 *  - Real ic_skydive_logo asset inside the pulsing center Orb and header brand.
 *  - Accurate Accessibility check (strictly OPTIONAL for Google TV / Onida firmware).
 */
class MainActivity : AppCompatActivity(), TextToSpeech.OnInitListener {

    private lateinit var orbOuterRing: View
    private lateinit var orbAccentRing: View
    private lateinit var orbStatusLine: TextView
    private lateinit var transcriptLine: TextView
    private lateinit var commandInput: EditText
    private lateinit var micButton: Button
    private lateinit var wakeChip: Button

    private lateinit var overlayDot: View
    private lateinit var micDot: View
    private lateinit var notifDot: View
    private lateinit var bridgeDot: View
    private lateinit var bridgePillText: TextView
    private lateinit var a11yPillText: TextView
    private lateinit var visionPillText: TextView

    private var orbAnimSet: AnimatorSet? = null
    private var spinAnimator: ObjectAnimator? = null
    private var pendingMicAction: String = "" // "manual" | "wake"
    private var awaitingExternalVoiceResult: Boolean = false

    private var fallbackRecognizer: SpeechRecognizer? = null
    private var fallbackListening: Boolean = false
    private var fallbackTts: TextToSpeech? = null
    private var fallbackTtsReady: Boolean = false

    private val stateReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == SkydiveTvService.ACTION_STATE_UPDATE) {
                val state = intent.getStringExtra(SkydiveTvService.EXTRA_STATE) ?: "IDLE"
                val userText = intent.getStringExtra(SkydiveTvService.EXTRA_USER_TEXT).orEmpty()
                val replyText = intent.getStringExtra(SkydiveTvService.EXTRA_REPLY_TEXT).orEmpty()
                val wakeOn = intent.getBooleanExtra(SkydiveTvService.EXTRA_WAKE_ENABLED, false)
                runOnUiThread {
                    if (!awaitingExternalVoiceResult) {
                        syncUiState(state, userText, replyText, wakeOn)
                    }
                }
            }
        }
    }

    private val speechIntentLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        awaitingExternalVoiceResult = false
        val spoken = if (result.resultCode == Activity.RESULT_OK) {
            result.data
                ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
                ?.firstOrNull()
                ?.trim()
                .orEmpty()
        } else {
            ""
        }
        if (spoken.isNotEmpty()) {
            runAndDisplayCommand(spoken)
        } else {
            val svc = SkydiveTvService.activeInstance
            svc?.resumeAfterExternalVoice(500L)
            val snap = svc?.getLiveSnapshot()
            syncUiState(
                snap?.state ?: "IDLE",
                snap?.userText.orEmpty(),
                "Didn't catch that.",
                snap?.wakeEnabled == true
            )
        }
    }

    private val notifLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) {
        refreshStatuses()
    }

    private val micPermLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        refreshStatuses()
        val action = pendingMicAction
        pendingMicAction = ""
        if (!granted) {
            syncUiState("ERROR", "", "Mic permission denied. Type a command below.", false)
            return@registerForActivityResult
        }
        when (action) {
            "wake" -> enableWakeWordWithService()
            "manual" -> launchPrimaryVoiceInput()
        }
    }

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            SkydiveTvService.setProjectionGrant(result.resultCode, result.data)
            val snap = SkydiveTvService.activeInstance?.getLiveSnapshot()
            syncUiState(
                snap?.state ?: "IDLE",
                snap?.userText.orEmpty(),
                "Screen vision enabled.",
                snap?.wakeEnabled == true
            )
        }
        refreshStatuses()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        fallbackTts = TextToSpeech(this, this)
        setContentView(build1080pTvUi())

        val filter = IntentFilter(SkydiveTvService.ACTION_STATE_UPDATE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(stateReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(stateReceiver, filter)
        }

        refreshStatuses()
    }

    override fun onResume() {
        super.onResume()
        refreshStatuses()
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            val res = fallbackTts?.setLanguage(Locale.getDefault())
            if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                fallbackTts?.setLanguage(Locale.US)
            }
            fallbackTtsReady = true
        }
    }

    override fun onDestroy() {
        stopOrbAnimations()
        try {
            unregisterReceiver(stateReceiver)
        } catch (_: Exception) {
            // Ignore.
        }
        stopFallbackListening()
        try {
            fallbackRecognizer?.destroy()
        } catch (_: Exception) {
            // Ignore.
        }
        fallbackRecognizer = null
        try {
            fallbackTts?.stop()
            fallbackTts?.shutdown()
        } catch (_: Exception) {
            // Ignore.
        }
        fallbackTts = null
        fallbackTtsReady = false
        super.onDestroy()
    }

    private fun build1080pTvUi(): View {
        val d = resources.displayMetrics.density

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#04070F"))
            // Comfortable 1080p TV overscan margins (zero clipping).
            setPadding((42 * d).toInt(), (22 * d).toInt(), (42 * d).toInt(), (22 * d).toInt())
        }

        // ── TOP BAR: Minimal Brand (Left) + Compact Status Dots (Right) ──
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }

        val brandRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val miniLogo = ImageView(this).apply {
            val sz = (26 * d).toInt()
            layoutParams = LinearLayout.LayoutParams(sz, sz).apply { marginEnd = (10 * d).toInt() }
            setImageResource(R.drawable.ic_skydive_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
        }
        val title = TextView(this).apply {
            text = "Skydive TV"
            textSize = 18f
            setTextColor(Color.parseColor("#F8FAFC"))
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            letterSpacing = -0.01f
        }
        brandRow.addView(miniLogo)
        brandRow.addView(title)

        val dotsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL or Gravity.END
        }

        overlayDot = makeDotView()
        micDot = makeDotView()
        notifDot = makeDotView()
        bridgeDot = makeDotView()
        bridgePillText = TextView(this)
        visionPillText = TextView(this)
        a11yPillText = TextView(this)

        dotsRow.addView(makeStatusDotPill("Overlay", overlayDot) {
            startActivity(
                Intent(
                    Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:$packageName")
                )
            )
        })
        dotsRow.addView(makeStatusDotPill("Mic", micDot) {
            pendingMicAction = ""
            micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
        })
        dotsRow.addView(makeStatusDotPill("Notif", notifDot) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        })
        dotsRow.addView(makeLabelStatusPill(visionPillText, "Vision · Opt") {
            val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            screenCaptureLauncher.launch(mpm.createScreenCaptureIntent())
        })
        dotsRow.addView(makeLabelStatusPill(a11yPillText, "A11y · Opt") {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        })
        dotsRow.addView(makeBridgeDotPill {
            toggleBridge()
        })

        topBar.addView(brandRow)
        topBar.addView(dotsRow)
        root.addView(topBar)

        // ── CENTER STAGE: Large Glowing Skydive Logo Orb + Status + Transcript ──
        val centerStage = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
            clipChildren = false
            clipToPadding = false
        }

        val orbFrame = FrameLayout(this).apply {
            val sz = (146 * d).toInt()
            layoutParams = LinearLayout.LayoutParams(sz, sz)
            clipChildren = false
            clipToPadding = false
        }
        orbOuterRing = View(this).apply {
            val sz = (138 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#1438BDF8"))
                setStroke((1.5f * d).toInt().coerceAtLeast(1), Color.parseColor("#5538BDF8"))
            }
        }
        orbAccentRing = View(this).apply {
            val sz = (112 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.TRANSPARENT)
                setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor("#9938BDF8"))
            }
        }
        val orbGlassBadge = FrameLayout(this).apply {
            val sz = (96 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#EA080F1E"))
                setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#55E0F2FE"))
            }
            elevation = 12 * d
        }
        val orbLogo = ImageView(this).apply {
            val sz = (80 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            setImageResource(R.drawable.ic_skydive_logo)
            scaleType = ImageView.ScaleType.FIT_CENTER
        }
        orbGlassBadge.addView(orbLogo)
        orbFrame.addView(orbOuterRing)
        orbFrame.addView(orbAccentRing)
        orbFrame.addView(orbGlassBadge)

        orbStatusLine = TextView(this).apply {
            text = "Ready"
            textSize = 22f
            setTextColor(Color.parseColor("#F8FAFC"))
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            setPadding(0, (14 * d).toInt(), 0, (4 * d).toInt())
        }

        transcriptLine = TextView(this).apply {
            text = "Press Mic or type a command to control your TV."
            textSize = 14f
            setTextColor(Color.parseColor("#8CA2C4"))
            gravity = Gravity.CENTER
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            maxWidth = (640 * d).toInt()
            setPadding((16 * d).toInt(), 0, (16 * d).toInt(), 0)
        }

        centerStage.addView(orbFrame)
        centerStage.addView(orbStatusLine)
        centerStage.addView(transcriptLine)
        root.addView(centerStage)

        // ── SLIM PILL COMMAND BAR: Input + Glowing Mic + Send ──
        val pillBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding((16 * d).toInt(), (5 * d).toInt(), (6 * d).toInt(), (5 * d).toInt())
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 999f
                setColor(Color.parseColor("#CC0C1424"))
                setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#2A4166"))
            }
            layoutParams = LinearLayout.LayoutParams(
                (690 * d).toInt(),
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                gravity = Gravity.CENTER_HORIZONTAL
                bottomMargin = (14 * d).toInt()
            }
        }

        commandInput = EditText(this).apply {
            hint = "Ask or type a command..."
            setHintTextColor(Color.parseColor("#64748B"))
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 14f
            isSingleLine = true
            background = makeTransparentInputFocusBg()
            imeOptions = EditorInfo.IME_ACTION_SEND
            setPadding((10 * d).toInt(), (8 * d).toInt(), (10 * d).toInt(), (8 * d).toInt())
            isFocusable = true
            isFocusableInTouchMode = true
            setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_SEND || actionId == EditorInfo.IME_ACTION_DONE) {
                    submitTypedCommand()
                    true
                } else {
                    false
                }
            }
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = (8 * d).toInt()
            }
        }

        micButton = makePillButton("Mic", "#0891B2", "#22D3EE") {
            onMicPressed()
        }
        val sendButton = makePillButton("Send", "#17253B", "#38BDF8") {
            submitTypedCommand()
        }

        pillBar.addView(commandInput)
        pillBar.addView(
            micButton,
            LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { marginEnd = (6 * d).toInt() }
        )
        pillBar.addView(sendButton)
        root.addView(pillBar)

        // ── BOTTOM ROW: Compact Quick Chips + Wake Word Pill ──
        val chipsRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }

        val quickChips = listOf(
            "Play/Pause" to "toggle playback",
            "Skip 30s" to "skip 30s",
            "Mute" to "mute",
            "Vol +" to "volume up",
            "YouTube" to "open youtube",
            "Netflix" to "open netflix",
            "Home" to "go home"
        )
        quickChips.forEach { (label, cmd) ->
            val chip = makePillButton(label, "#0F1829", "#38BDF8", textSizeSp = 12f, padH = 13, padV = 7) {
                runAndDisplayCommand(cmd)
            }
            chipsRow.addView(
                chip,
                LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply { marginEnd = (8 * d).toInt() }
            )
        }

        wakeChip = makePillButton("Wake: OFF", "#121C2E", "#38BDF8", textSizeSp = 12f, padH = 13, padV = 7) {
            onWakeTogglePressed()
        }
        chipsRow.addView(wakeChip)
        root.addView(chipsRow)

        return root
    }

    // ── VOICE INPUT (Katniss RecognizerIntent primary, SpeechRecognizer fallback) ──

    private fun onMicPressed() {
        if (!hasMicPermission()) {
            pendingMicAction = "manual"
            micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        launchPrimaryVoiceInput()
    }

    private fun launchPrimaryVoiceInput() {
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PROMPT, "Ask Skydive TV")
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
        }
        val canHandle = intent.resolveActivity(packageManager) != null
        if (canHandle) {
            awaitingExternalVoiceResult = true
            SkydiveTvService.activeInstance?.pauseForExternalVoice()
            syncUiState(
                "LISTENING",
                "",
                "Listening via TV remote mic...",
                SkydiveTvService.activeInstance?.isWakeWordActive() == true
            )
            try {
                speechIntentLauncher.launch(intent)
                return
            } catch (_: Exception) {
                awaitingExternalVoiceResult = false
            }
        }
        // Fallback only when no activity handles ACTION_RECOGNIZE_SPEECH.
        triggerFallbackSpeechRecognizer()
    }

    private fun triggerFallbackSpeechRecognizer() {
        val svc = SkydiveTvService.activeInstance
        if (svc != null) {
            svc.startManualVoiceCommand()
            return
        }
        if (fallbackListening) {
            stopFallbackListening()
            syncUiState("IDLE", "", "Ready", false)
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            syncUiState("ERROR", "", "Voice unavailable on this TV. Type a command.", false)
            return
        }
        try {
            if (fallbackRecognizer == null) {
                fallbackRecognizer = SpeechRecognizer.createSpeechRecognizer(this).apply {
                    setRecognitionListener(object : RecognitionListener {
                        override fun onReadyForSpeech(params: Bundle?) {
                            fallbackListening = true
                            syncUiState("LISTENING", "", "Listening...", false)
                        }
                        override fun onBeginningOfSpeech() {}
                        override fun onRmsChanged(rmsdB: Float) {}
                        override fun onBufferReceived(buffer: ByteArray?) {}
                        override fun onEndOfSpeech() {
                            fallbackListening = false
                            syncUiState("THINKING", "", "Thinking...", false)
                        }
                        override fun onError(error: Int) {
                            fallbackListening = false
                            syncUiState("ERROR", "", "Voice error ($error). Try typing.", false)
                        }
                        override fun onResults(results: Bundle?) {
                            fallbackListening = false
                            val spoken = results
                                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                                ?.firstOrNull()
                                ?.trim()
                                .orEmpty()
                            if (spoken.isNotEmpty()) {
                                runAndDisplayCommand(spoken)
                            } else {
                                syncUiState("IDLE", "", "Didn't catch that.", false)
                            }
                        }
                        override fun onPartialResults(partialResults: Bundle?) {
                            val partial = partialResults
                                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                                ?.firstOrNull()
                                ?.trim()
                                .orEmpty()
                            if (partial.isNotEmpty()) {
                                transcriptLine.text = "\"$partial\""
                            }
                        }
                        override fun onEvent(eventType: Int, params: Bundle?) {}
                    })
                }
            }
            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            }
            fallbackRecognizer?.startListening(intent)
        } catch (_: Exception) {
            fallbackListening = false
            syncUiState("ERROR", "", "Could not start voice input.", false)
        }
    }

    private fun stopFallbackListening() {
        val hadActive = fallbackListening
        fallbackListening = false
        if (!hadActive) return
        try {
            fallbackRecognizer?.stopListening()
            fallbackRecognizer?.cancel()
        } catch (_: Exception) {
            // Ignore.
        }
    }

    // ── WAKE WORD & BRIDGE CONTROLS ──

    private fun onWakeTogglePressed() {
        val svc = SkydiveTvService.activeInstance
        val currentlyOn = svc?.isWakeWordActive() == true
        if (currentlyOn) {
            SkydiveTvService.setWakeWordPrefEnabled(this, false)
            svc.setWakeWordEnabled(false)
            refreshStatuses()
            return
        }
        if (!hasMicPermission()) {
            pendingMicAction = "wake"
            micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        enableWakeWordWithService()
    }

    private fun enableWakeWordWithService() {
        SkydiveTvService.setWakeWordPrefEnabled(this, true)
        val svc = SkydiveTvService.activeInstance
        if (svc != null) {
            val active = svc.setWakeWordEnabled(true)
            val snap = svc.getLiveSnapshot()
            syncUiState(snap.state, snap.userText, snap.replyText, active)
        } else {
            val serviceIntent = Intent(this, SkydiveTvService::class.java)
            ContextCompat.startForegroundService(this, serviceIntent)
            if (Settings.canDrawOverlays(this)) {
                startService(Intent(this, TvOverlayHud::class.java))
            }
            syncUiState("WAKE_WORD", "", "Starting Wake Word...", true)
            window.decorView.postDelayed({ refreshStatuses() }, 400L)
        }
    }

    private fun toggleBridge() {
        val serviceIntent = Intent(this, SkydiveTvService::class.java)
        val overlayIntent = Intent(this, TvOverlayHud::class.java)
        if (SkydiveTvService.isRunning) {
            stopService(serviceIntent)
            stopService(overlayIntent)
            syncUiState("IDLE", "", "Bridge stopped.", false)
        } else {
            ContextCompat.startForegroundService(this, serviceIntent)
            if (Settings.canDrawOverlays(this)) {
                startService(overlayIntent)
            }
        }
        window.decorView.postDelayed({ refreshStatuses() }, 350L)
    }

    private fun submitTypedCommand() {
        val text = commandInput.text?.toString()?.trim().orEmpty()
        if (text.isEmpty()) return
        commandInput.setText("")
        runAndDisplayCommand(text)
    }

    private fun runAndDisplayCommand(cmd: String) {
        val svc = SkydiveTvService.activeInstance
        val wakeOn = svc?.isWakeWordActive() == true
        syncUiState("THINKING", cmd, "Thinking...", wakeOn)

        val res = SkydiveTvService.executeLocalCommand(this, cmd, speakReply = svc != null)
        val ok = res.optBoolean("ok", false)
        val reply = res.optString("message", if (ok) "Done." else "Command failed.")

        if (svc == null) {
            syncUiState(if (ok) "SPEAKING" else "ERROR", cmd, reply, false)
            if (fallbackTtsReady) {
                try {
                    fallbackTts?.speak(
                        reply,
                        TextToSpeech.QUEUE_FLUSH,
                        null,
                        "skydive_ui_${System.currentTimeMillis()}"
                    )
                } catch (_: Exception) {
                    // Ignore.
                }
            }
        }
    }

    // ── SINGLE SOURCE OF TRUTH UI SYNC ──

    private fun syncUiState(rawState: String, userText: String, replyText: String, wakeOn: Boolean) {
        // Hard guard: never display WAKE_WORD unless wakeOn is strictly true.
        val norm = when {
            rawState.equals("WAKE_WORD", ignoreCase = true) && !wakeOn -> "IDLE"
            else -> rawState.uppercase()
        }
        val d = resources.displayMetrics.density

        val style = when (norm) {
            "WAKE_WORD" -> OrbVisual("Wake Word", "#38BDF8", "#1F38BDF8", "#9938BDF8", 2100L, 1.09f, false)
            "LISTENING" -> OrbVisual("Listening...", "#22D3EE", "#3622D3EE", "#DD22D3EE", 600L, 1.2f, false)
            "THINKING" -> OrbVisual("Thinking...", "#818CF8", "#2B818CF8", "#BB818CF8", 520L, 1.12f, true)
            "SPEAKING" -> OrbVisual("Speaking...", "#34D399", "#2834D399", "#AA34D399", 720L, 1.13f, false)
            "ERROR" -> OrbVisual("Error", "#FB7185", "#28FB7185", "#BBFB7185", 1000L, 1.05f, false)
            else -> OrbVisual("Ready", "#38BDF8", "#1238BDF8", "#6638BDF8", 3000L, 1.03f, false)
        }

        val accent = Color.parseColor(style.accentHex)
        orbStatusLine.text = style.label
        orbStatusLine.setTextColor(if (norm == "IDLE") Color.parseColor("#F8FAFC") else accent)

        val cleanReply = if (norm == "IDLE" && replyText.equals("Wake Word Ready", ignoreCase = true)) {
            "Press Mic or type a command to control your TV."
        } else {
            replyText.ifBlank { "Ready" }
        }
        transcriptLine.text = if (userText.isNotBlank() && norm != "IDLE") {
            "\"$userText\"  →  $cleanReply"
        } else {
            cleanReply
        }

        (orbOuterRing.background as? GradientDrawable)?.apply {
            setColor(Color.parseColor(style.fillHex))
            setStroke((1.5f * d).toInt().coerceAtLeast(1), Color.parseColor(style.ringHex))
        }
        (orbAccentRing.background as? GradientDrawable)?.setStroke(
            (2 * d).toInt().coerceAtLeast(2),
            accent
        )

        // Keep Wake toggle pill strictly synced with the same wakeOn flag.
        wakeChip.text = if (wakeOn) "Wake: ON" else "Wake: OFF"
        wakeChip.background = makePillStates(if (wakeOn) "#0369A1" else "#121C2E", "#38BDF8")

        micButton.text = if (norm == "LISTENING") "Listening..." else "Mic"
        applyOrbAnimation(style)
    }

    private data class OrbVisual(
        val label: String,
        val accentHex: String,
        val fillHex: String,
        val ringHex: String,
        val durationMs: Long,
        val maxScale: Float,
        val spin: Boolean
    )

    private fun applyOrbAnimation(style: OrbVisual) {
        stopOrbAnimations()
        val sx = ObjectAnimator.ofFloat(orbOuterRing, "scaleX", 1f, style.maxScale).apply {
            duration = style.durationMs
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        }
        val sy = ObjectAnimator.ofFloat(orbOuterRing, "scaleY", 1f, style.maxScale).apply {
            duration = style.durationMs
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        }
        val alpha = ObjectAnimator.ofFloat(orbOuterRing, "alpha", 0.95f, 0.42f).apply {
            duration = style.durationMs
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        }
        orbAnimSet = AnimatorSet().apply {
            playTogether(sx, sy, alpha)
            start()
        }
        if (style.spin) {
            spinAnimator = ObjectAnimator.ofFloat(orbAccentRing, "rotation", 0f, 360f).apply {
                duration = 1200L
                repeatCount = ValueAnimator.INFINITE
                interpolator = LinearInterpolator()
                start()
            }
        }
    }

    private fun stopOrbAnimations() {
        orbAnimSet?.cancel()
        orbAnimSet = null
        spinAnimator?.cancel()
        spinAnimator = null
        if (::orbAccentRing.isInitialized) orbAccentRing.rotation = 0f
    }

    // ── ACCURATE STATUS & PERMISSION CHECKS ──

    private fun refreshStatuses() {
        val overlayOk = Settings.canDrawOverlays(this)
        val micOk = hasMicPermission()
        val notifOk = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val accOk = isAccessibilityStrictlyEnabled()
        val visionOk = SkydiveTvService.hasScreenCaptureConsent
        val bridgeOk = SkydiveTvService.isRunning

        setDotColor(overlayDot, if (overlayOk) "#34D399" else "#FBBF24")
        setDotColor(micDot, if (micOk) "#34D399" else "#FBBF24")
        setDotColor(notifDot, if (notifOk) "#34D399" else "#FBBF24")
        setDotColor(bridgeDot, if (bridgeOk) "#22D3EE" else "#64748B")
        bridgePillText.text = if (bridgeOk) "Bridge" else "Start"

        visionPillText.text = if (visionOk) "Vision ✓" else "Vision · Opt"
        visionPillText.setTextColor(Color.parseColor(if (visionOk) "#34D399" else "#8CA2C4"))

        a11yPillText.text = if (accOk) "A11y ✓" else "A11y · Opt"
        a11yPillText.setTextColor(Color.parseColor(if (accOk) "#34D399" else "#8CA2C4"))

        val snap = SkydiveTvService.activeInstance?.getLiveSnapshot()
        if (snap != null) {
            syncUiState(snap.state, snap.userText, snap.replyText, snap.wakeEnabled)
        } else {
            syncUiState("IDLE", "", "Press Mic or type a command to control your TV.", false)
        }
    }

    /**
     * Strict Accessibility check: avoids false GRANTED readings on OEM Google TV builds.
     */
    private fun isAccessibilityStrictlyEnabled(): Boolean {
        if (TvAccessibilityService.isConnected()) return true
        val enabledFlag = try {
            Settings.Secure.getInt(contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0)
        } catch (_: Exception) {
            0
        }
        if (enabledFlag != 1) return false

        val expected = ComponentName(this, TvAccessibilityService::class.java)
        val expectedFlat = expected.flattenToString()
        val expectedShort = expected.flattenToShortString()
        val setting = Settings.Secure.getString(
            contentResolver,
            Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
        ).orEmpty()

        val inSecureSetting = setting.split(':').any { entry ->
            entry.equals(expectedFlat, ignoreCase = true) ||
                entry.equals(expectedShort, ignoreCase = true)
        }
        if (!inSecureSetting) return false

        val am = getSystemService(ACCESSIBILITY_SERVICE) as AccessibilityManager
        val list = am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
        return list.any { info ->
            val si = info.resolveInfo?.serviceInfo
            si != null &&
                si.packageName == packageName &&
                si.name == TvAccessibilityService::class.java.name
        }
    }

    private fun hasMicPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    // ── COMPACT OBSIDIAN UI HELPERS ──

    private fun makeDotView(): View {
        val d = resources.displayMetrics.density
        val sz = (7 * d).toInt()
        return View(this).apply {
            layoutParams = LinearLayout.LayoutParams(sz, sz).apply { marginEnd = (6 * d).toInt() }
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#64748B"))
            }
        }
    }

    private fun setDotColor(dot: View, hex: String) {
        (dot.background as? GradientDrawable)?.setColor(Color.parseColor(hex))
    }

    private fun makeStatusDotPill(label: String, dot: View, onClick: () -> Unit): LinearLayout {
        val d = resources.displayMetrics.density
        return LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            isFocusable = true
            isFocusableInTouchMode = true
            setPadding((10 * d).toInt(), (5 * d).toInt(), (10 * d).toInt(), (5 * d).toInt())
            background = makePillStates("#0E1626", "#38BDF8")
            addView(dot)
            addView(TextView(context).apply {
                text = label
                textSize = 11f
                setTextColor(Color.parseColor("#CBD5E1"))
            })
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = (6 * d).toInt() }
        }
    }

    private fun makeLabelStatusPill(textView: TextView, initial: String, onClick: () -> Unit): LinearLayout {
        val d = resources.displayMetrics.density
        return LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            isFocusable = true
            isFocusableInTouchMode = true
            setPadding((10 * d).toInt(), (5 * d).toInt(), (10 * d).toInt(), (5 * d).toInt())
            background = makePillStates("#0C1322", "#38BDF8")
            textView.apply {
                text = initial
                textSize = 11f
                setTextColor(Color.parseColor("#8CA2C4"))
            }
            addView(textView)
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = (6 * d).toInt() }
        }
    }

    private fun makeBridgeDotPill(onClick: () -> Unit): LinearLayout {
        val d = resources.displayMetrics.density
        return LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            isFocusable = true
            isFocusableInTouchMode = true
            setPadding((11 * d).toInt(), (5 * d).toInt(), (11 * d).toInt(), (5 * d).toInt())
            background = makePillStates("#0E223B", "#22D3EE")
            addView(bridgeDot)
            bridgePillText.apply {
                text = "Start"
                textSize = 11f
                setTextColor(Color.parseColor("#E0F2FE"))
                typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            }
            addView(bridgePillText)
            setOnClickListener { onClick() }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { marginStart = (8 * d).toInt() }
        }
    }

    private fun makeTransparentInputFocusBg(): StateListDrawable {
        val d = resources.displayMetrics.density
        val normal = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.TRANSPARENT)
        }
        val focused = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.parseColor("#1838BDF8"))
            setStroke((1.5f * d).toInt().coerceAtLeast(1), Color.parseColor("#38BDF8"))
        }
        return StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), focused)
            addState(intArrayOf(), normal)
        }
    }

    private fun makePillStates(baseHex: String, focusStrokeHex: String): StateListDrawable {
        val d = resources.displayMetrics.density
        val normal = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.parseColor(baseHex))
            setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#243652"))
        }
        val focused = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.parseColor("#0EA5E9"))
            setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor(focusStrokeHex))
        }
        return StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), focused)
            addState(intArrayOf(android.R.attr.state_selected), focused)
            addState(intArrayOf(android.R.attr.state_pressed), focused)
            addState(intArrayOf(), normal)
        }
    }

    private fun makePillButton(
        label: String,
        baseHex: String,
        focusHex: String,
        textSizeSp: Float = 13f,
        padH: Int = 16,
        padV: Int = 8,
        onClick: () -> Unit
    ): Button {
        val d = resources.displayMetrics.density
        return Button(this).apply {
            text = label
            isAllCaps = false
            textSize = textSizeSp
            setTextColor(Color.parseColor("#F8FAFC"))
            background = makePillStates(baseHex, focusHex)
            isFocusable = true
            isFocusableInTouchMode = true
            minHeight = 0
            minimumHeight = 0
            minWidth = 0
            minimumWidth = 0
            setPadding((padH * d).toInt(), (padV * d).toInt(), (padH * d).toInt(), (padV * d).toInt())
            setOnClickListener { onClick() }
        }
    }
}
