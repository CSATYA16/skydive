package com.skydive.tv

import android.Manifest
import android.accessibilityservice.AccessibilityServiceInfo
import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.app.Activity
import android.content.BroadcastReceiver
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
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import java.util.Locale

/**
 * Mac-parity, standalone dark obsidian UI for Skydive TV on Google TV / Onida firmware.
 * Features an animated pulsing central Skydive Orb, Wake Word toggle, Voice + TTS,
 * D-pad focus highlights, Quick Command chips, and optional Accessibility/Vision badges.
 */
class MainActivity : AppCompatActivity(), TextToSpeech.OnInitListener {

    private lateinit var orbOuterRing: View
    private lateinit var orbInnerCore: View
    private lateinit var orbStateLabel: TextView
    private lateinit var micButton: Button
    private lateinit var wakeToggleButton: Button
    private lateinit var bridgeButton: Button
    private lateinit var commandInput: EditText
    private lateinit var transcriptBadge: TextView
    private lateinit var transcriptUserText: TextView
    private lateinit var transcriptReplyText: TextView

    private lateinit var overlayBadge: TextView
    private lateinit var micBadge: TextView
    private lateinit var notifBadge: TextView
    private lateinit var accBadge: TextView
    private lateinit var visionBadge: TextView

    private var orbAnimatorSet: AnimatorSet? = null
    private var currentOrbState: String = "IDLE"
    private var pendingMicAction: String = "" // "manual" | "wake"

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
                    if (userText.isNotEmpty()) transcriptUserText.text = "You: $userText"
                    applyVisualState(state, replyText.ifBlank { "Ready" })
                    updateWakeButton(wakeOn)
                    updateBridgeButton()
                }
            }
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
            applyVisualState("ERROR", "Microphone permission denied. Use the text bar below.")
            return@registerForActivityResult
        }
        when (action) {
            "wake" -> enableWakeWordWithService()
            "manual" -> triggerManualMic()
        }
    }

    private val screenCaptureLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK && result.data != null) {
            SkydiveTvService.setProjectionGrant(result.resultCode, result.data)
            applyVisualState("IDLE", "Screen context ready for AI vision Q&A.")
        } else {
            applyVisualState("IDLE", "Screen context skipped (optional).")
        }
        refreshStatuses()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        fallbackTts = TextToSpeech(this, this)
        setContentView(buildMacParityTvUi())

        val filter = IntentFilter(SkydiveTvService.ACTION_STATE_UPDATE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(stateReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(stateReceiver, filter)
        }

        refreshStatuses()
        applyVisualState(
            if (SkydiveTvService.activeInstance?.isWakeWordActive() == true) "WAKE_WORD" else "IDLE",
            "Ready for voice or remote commands."
        )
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
        stopOrbAnimation()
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

    private fun buildMacParityTvUi(): View {
        val d = resources.displayMetrics.density
        val padX = (34 * d).toInt()
        val padY = (20 * d).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#050811"))
            setPadding(padX, padY, padX, padY)
        }

        // Top Header + Central Pulsing Skydive Orb
        val heroRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = (14 * d).toInt() }
        }

        val brandCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val title = TextView(this).apply {
            text = "Skydive TV"
            textSize = 28f
            setTextColor(Color.parseColor("#F8FAFC"))
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            letterSpacing = -0.02f
        }
        val subtitle = TextView(this).apply {
            text = "Standalone Google TV Copilot · ws://127.0.0.1:${SkydiveTvService.PORT}"
            textSize = 13f
            setTextColor(Color.parseColor("#7E92B2"))
            setPadding(0, (2 * d).toInt(), 0, 0)
        }
        brandCol.addView(title)
        brandCol.addView(subtitle)

        // Central Animated Orb Container
        val orbCluster = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                marginStart = (16 * d).toInt()
                marginEnd = (16 * d).toInt()
            }
        }
        val orbFrame = FrameLayout(this).apply {
            val size = (86 * d).toInt()
            layoutParams = LinearLayout.LayoutParams(size, size)
        }
        orbOuterRing = View(this).apply {
            val sz = (82 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#1822D3EE"))
                setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor("#6638BDF8"))
            }
        }
        orbInnerCore = View(this).apply {
            val sz = (46 * d).toInt()
            layoutParams = FrameLayout.LayoutParams(sz, sz, Gravity.CENTER)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                colors = intArrayOf(Color.parseColor("#38BDF8"), Color.parseColor("#0C4A6E"))
                gradientType = GradientDrawable.RADIAL_GRADIENT
                gradientRadius = sz * 0.65f
                setStroke((1.5f * d).toInt().coerceAtLeast(1), Color.parseColor("#AAE0F2FE"))
            }
            elevation = 8 * d
        }
        orbFrame.addView(orbOuterRing)
        orbFrame.addView(orbInnerCore)
        orbStateLabel = TextView(this).apply {
            text = "IDLE"
            textSize = 11f
            setTextColor(Color.parseColor("#38BDF8"))
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            setPadding(0, (4 * d).toInt(), 0, 0)
        }
        orbCluster.addView(orbFrame)
        orbCluster.addView(orbStateLabel)

        val rightSpacer = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        val visionBtn = makeTvButton("Screen Vision", "#111C31") {
            val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            screenCaptureLauncher.launch(mpm.createScreenCaptureIntent())
        }
        rightSpacer.addView(visionBtn)

        heroRow.addView(brandCol)
        heroRow.addView(orbCluster)
        heroRow.addView(rightSpacer)
        root.addView(heroRow)

        // Controls Row: Ask Skydive (Mic), Wake Word Toggle, Start/Stop Bridge, Command Input
        val controlsCard = makeGlassCard().apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = (12 * d).toInt() }
        }

        val actionBtnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = (10 * d).toInt() }
        }
        micButton = makeTvButton("Ask Skydive (Mic)", "#0E7490") {
            onMicPressed()
        }
        wakeToggleButton = makeTvButton("Wake Word: OFF", "#1E293B") {
            onWakeTogglePressed()
        }
        bridgeButton = makeTvButton("Start Bridge", "#0284C7") {
            toggleBridge()
        }
        actionBtnRow.addView(
            micButton,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = (10 * d).toInt()
            }
        )
        actionBtnRow.addView(
            wakeToggleButton,
            LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT).apply {
                marginEnd = (10 * d).toInt()
            }
        )
        actionBtnRow.addView(bridgeButton)
        controlsCard.addView(actionBtnRow)

        // Text Command Input Bar
        val inputRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        commandInput = EditText(this).apply {
            hint = "Ask or type a command (e.g. \"open Netflix\", \"volume 35%\", \"what time\", \"help\")..."
            setHintTextColor(Color.parseColor("#64748B"))
            setTextColor(Color.parseColor("#F8FAFC"))
            textSize = 14f
            isSingleLine = true
            imeOptions = EditorInfo.IME_ACTION_SEND
            setPadding((14 * d).toInt(), (10 * d).toInt(), (14 * d).toInt(), (10 * d).toInt())
            background = makeInputBackground()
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
                marginEnd = (10 * d).toInt()
            }
        }
        val sendBtn = makeTvButton("Send", "#1E293B") {
            submitTypedCommand()
        }
        inputRow.addView(commandInput)
        inputRow.addView(sendBtn)
        controlsCard.addView(inputRow)
        root.addView(controlsCard)

        // Live Transcript & Reply Card
        val transcriptCard = makeGlassCard().apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = (12 * d).toInt() }
        }
        transcriptBadge = TextView(this).apply {
            text = "IDLE"
            textSize = 11f
            typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            setPadding((9 * d).toInt(), (4 * d).toInt(), (9 * d).toInt(), (4 * d).toInt())
        }
        val transcriptCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = (12 * d).toInt()
            }
        }
        transcriptUserText = TextView(this).apply {
            text = "You: —"
            textSize = 12f
            setTextColor(Color.parseColor("#94A3B8"))
            maxLines = 1
        }
        transcriptReplyText = TextView(this).apply {
            text = "Skydive: Ready for voice or remote commands."
            textSize = 15f
            setTextColor(Color.parseColor("#E0F2FE"))
            maxLines = 2
        }
        transcriptCol.addView(transcriptUserText)
        transcriptCol.addView(transcriptReplyText)
        transcriptCard.addView(transcriptBadge)
        transcriptCard.addView(transcriptCol)
        root.addView(transcriptCard)

        // Quick Command Chips Row
        val chipsCard = makeGlassCard().apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = (12 * d).toInt() }
        }
        val chipsHeader = TextView(this).apply {
            text = "Quick TV Commands (Direct AudioManager & PackageManager)"
            textSize = 12f
            setTextColor(Color.parseColor("#7E92B2"))
            setPadding(0, 0, 0, (8 * d).toInt())
        }
        val chipRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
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
        quickChips.forEachIndexed { idx, (label, cmd) ->
            val btn = makeTvButton(label, "#162238") {
                runAndDisplayCommand(cmd)
            }
            chipRow.addView(
                btn,
                LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    if (idx < quickChips.lastIndex) marginEnd = (8 * d).toInt()
                }
            )
        }
        chipsCard.addView(chipsHeader)
        chipsCard.addView(chipRow)
        root.addView(chipsCard)

        // Status Badges Row
        val statusRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            )
        }
        overlayBadge = TextView(this)
        micBadge = TextView(this)
        notifBadge = TextView(this)
        accBadge = TextView(this)
        visionBadge = TextView(this)

        statusRow.addView(
            makeStatusCard("Overlay HUD", overlayBadge, "Grant") {
                startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:$packageName")
                    )
                )
            },
            statusCardParams(d, addEndMargin = true)
        )
        statusRow.addView(
            makeStatusCard("Microphone", micBadge, "Allow") {
                pendingMicAction = ""
                micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
            },
            statusCardParams(d, addEndMargin = true)
        )
        statusRow.addView(
            makeStatusCard("Notifications", notifBadge, "Allow") {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                }
            },
            statusCardParams(d, addEndMargin = true)
        )
        statusRow.addView(
            makeStatusCard("Screen Vision", visionBadge, "Enable") {
                val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                screenCaptureLauncher.launch(mpm.createScreenCaptureIntent())
            },
            statusCardParams(d, addEndMargin = true)
        )
        statusRow.addView(
            makeStatusCard("Accessibility", accBadge, "Open") {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            },
            statusCardParams(d, addEndMargin = false)
        )
        root.addView(statusRow)

        return ScrollView(this).apply {
            isFillViewport = true
            setBackgroundColor(Color.parseColor("#050811"))
            addView(root)
        }
    }

    private fun statusCardParams(d: Float, addEndMargin: Boolean): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            if (addEndMargin) marginEnd = (8 * d).toInt()
        }
    }

    private fun onMicPressed() {
        if (!hasMicPermission()) {
            pendingMicAction = "manual"
            micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        triggerManualMic()
    }

    private fun triggerManualMic() {
        val svc = SkydiveTvService.activeInstance
        if (svc != null) {
            svc.startManualVoiceCommand()
            return
        }
        if (fallbackListening) {
            stopFallbackListening()
            applyVisualState("IDLE", "Listening cancelled.")
            return
        }
        beginFallbackListening()
    }

    private fun onWakeTogglePressed() {
        val svc = SkydiveTvService.activeInstance
        val currentlyOn = svc?.isWakeWordActive() ?: SkydiveTvService.isWakeWordPrefEnabled(this)
        if (currentlyOn) {
            SkydiveTvService.setWakeWordPrefEnabled(this, false)
            svc?.setWakeWordEnabled(false)
            updateWakeButton(false)
            applyVisualState("IDLE", "Wake Word turned OFF.")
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
            updateWakeButton(active)
        } else {
            val serviceIntent = Intent(this, SkydiveTvService::class.java)
            ContextCompat.startForegroundService(this, serviceIntent)
            if (Settings.canDrawOverlays(this)) {
                startService(Intent(this, TvOverlayHud::class.java))
            }
            updateWakeButton(true)
            applyVisualState("WAKE_WORD", "Starting Wake Word...")
            window.decorView.postDelayed({ refreshStatuses() }, 350L)
        }
    }

    private fun beginFallbackListening() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            applyVisualState("ERROR", "Speech service unavailable on this TV. Use the text box.")
            return
        }
        try {
            if (fallbackRecognizer == null) {
                fallbackRecognizer = SpeechRecognizer.createSpeechRecognizer(this).apply {
                    setRecognitionListener(object : RecognitionListener {
                        override fun onReadyForSpeech(params: Bundle?) {
                            fallbackListening = true
                            micButton.text = "Stop Listening"
                            applyVisualState("LISTENING", "Listening...")
                        }

                        override fun onBeginningOfSpeech() {}
                        override fun onRmsChanged(rmsdB: Float) {}
                        override fun onBufferReceived(buffer: ByteArray?) {}

                        override fun onEndOfSpeech() {
                            fallbackListening = false
                            micButton.text = "Ask Skydive (Mic)"
                            applyVisualState("THINKING", "Thinking...")
                        }

                        override fun onError(error: Int) {
                            fallbackListening = false
                            micButton.text = "Ask Skydive (Mic)"
                            val msg = when (error) {
                                SpeechRecognizer.ERROR_NO_MATCH -> "Didn't catch that. Try again."
                                SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "No speech detected."
                                SpeechRecognizer.ERROR_AUDIO -> "Mic audio error."
                                else -> "Voice error ($error)."
                            }
                            applyVisualState("ERROR", msg)
                        }

                        override fun onResults(results: Bundle?) {
                            fallbackListening = false
                            micButton.text = "Ask Skydive (Mic)"
                            val spoken = results
                                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                                ?.firstOrNull()
                                ?.trim()
                                .orEmpty()
                            if (spoken.isNotEmpty()) {
                                runAndDisplayCommand(spoken)
                            } else {
                                applyVisualState("IDLE", "Didn't catch that.")
                            }
                        }

                        override fun onPartialResults(partialResults: Bundle?) {
                            val partial = partialResults
                                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                                ?.firstOrNull()
                                ?.trim()
                                .orEmpty()
                            if (partial.isNotEmpty()) {
                                transcriptUserText.text = "You: $partial"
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
            micButton.text = "Ask Skydive (Mic)"
            applyVisualState("ERROR", "Could not start voice input.")
        }
    }

    private fun stopFallbackListening() {
        fallbackListening = false
        try {
            fallbackRecognizer?.stopListening()
            fallbackRecognizer?.cancel()
        } catch (_: Exception) {
            // Ignore.
        }
        if (::micButton.isInitialized) {
            micButton.text = "Ask Skydive (Mic)"
        }
    }

    private fun submitTypedCommand() {
        val text = commandInput.text?.toString()?.trim().orEmpty()
        if (text.isEmpty()) return
        commandInput.setText("")
        runAndDisplayCommand(text)
    }

    private fun runAndDisplayCommand(cmd: String) {
        transcriptUserText.text = "You: $cmd"
        applyVisualState("THINKING", "Thinking...")

        val serviceActive = SkydiveTvService.activeInstance != null
        val res = SkydiveTvService.executeLocalCommand(this, cmd, speakReply = serviceActive)
        val ok = res.optBoolean("ok", false)
        val reply = res.optString("message", if (ok) "Done." else "Command failed.")

        if (!serviceActive) {
            applyVisualState(if (ok) "SPEAKING" else "ERROR", reply)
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

    private fun applyVisualState(state: String, reply: String) {
        val norm = state.uppercase()
        currentOrbState = norm
        val d = resources.displayMetrics.density

        val (badgeLabel, accentHex, ringFillHex, innerEndHex, pulseMs, pulseScale) = when (norm) {
            "WAKE_WORD" -> OrbStyle("WAKE WORD", "#38BDF8", "#1E38BDF8", "#075985", 2200L, 1.07f)
            "LISTENING" -> OrbStyle("LISTENING", "#22D3EE", "#3322D3EE", "#0891B2", 650L, 1.18f)
            "THINKING" -> OrbStyle("THINKING", "#818CF8", "#2B818CF8", "#3730A3", 520L, 1.12f)
            "SPEAKING" -> OrbStyle("SPEAKING", "#34D399", "#2834D399", "#047857", 750L, 1.14f)
            "ERROR" -> OrbStyle("ERROR", "#FB7185", "#28FB7185", "#881337", 1200L, 1.04f)
            else -> OrbStyle("IDLE", "#38BDF8", "#1238BDF8", "#0C4A6E", 2800L, 1.03f)
        }

        val accentColor = Color.parseColor(accentHex)
        orbStateLabel.text = badgeLabel
        orbStateLabel.setTextColor(accentColor)

        (orbOuterRing.background as? GradientDrawable)?.apply {
            setColor(Color.parseColor(ringFillHex))
            setStroke((2 * d).toInt().coerceAtLeast(2), accentColor)
        }
        (orbInnerCore.background as? GradientDrawable)?.apply {
            colors = intArrayOf(accentColor, Color.parseColor(innerEndHex))
        }

        transcriptBadge.text = badgeLabel
        transcriptBadge.setTextColor(accentColor)
        transcriptBadge.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.parseColor(ringFillHex))
        }
        transcriptReplyText.text = "Skydive: $reply"

        micButton.text = if (norm == "LISTENING") "Listening..." else "Ask Skydive (Mic)"
        startOrbAnimation(pulseMs, pulseScale)
    }

    private data class OrbStyle(
        val label: String,
        val accentHex: String,
        val ringFillHex: String,
        val innerEndHex: String,
        val durationMs: Long,
        val scale: Float
    )

    private fun startOrbAnimation(durationMs: Long, maxScale: Float) {
        stopOrbAnimation()
        val sx = ObjectAnimator.ofFloat(orbOuterRing, "scaleX", 1f, maxScale).apply {
            duration = durationMs
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        }
        val sy = ObjectAnimator.ofFloat(orbOuterRing, "scaleY", 1f, maxScale).apply {
            duration = durationMs
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        }
        val alpha = ObjectAnimator.ofFloat(orbOuterRing, "alpha", 0.95f, 0.45f).apply {
            duration = durationMs
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        }
        orbAnimatorSet = AnimatorSet().apply {
            playTogether(sx, sy, alpha)
            start()
        }
    }

    private fun stopOrbAnimation() {
        orbAnimatorSet?.cancel()
        orbAnimatorSet = null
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
        window.decorView.postDelayed({ refreshStatuses() }, 300L)
    }

    private fun updateWakeButton(active: Boolean) {
        wakeToggleButton.text = if (active) "Wake Word: ON" else "Wake Word: OFF"
        wakeToggleButton.background = makeButtonStates(if (active) "#0369A1" else "#1E293B")
    }

    private fun updateBridgeButton() {
        val running = SkydiveTvService.isRunning
        bridgeButton.text = if (running) "Stop Bridge" else "Start Bridge"
        bridgeButton.background = makeButtonStates(if (running) "#0F766E" else "#0284C7")
    }

    private fun refreshStatuses() {
        val overlayOk = Settings.canDrawOverlays(this)
        val micOk = hasMicPermission()
        val notifOk = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
        val accOk = isAccessibilityEnabled()
        val visionOk = SkydiveTvService.hasScreenCaptureConsent

        styleBadge(overlayBadge, overlayOk, optional = false)
        styleBadge(micBadge, micOk, optional = false)
        styleBadge(notifBadge, notifOk, optional = false)
        styleBadge(visionBadge, visionOk, optional = true)
        styleBadge(accBadge, accOk, optional = true)

        updateBridgeButton()
        updateWakeButton(SkydiveTvService.activeInstance?.isWakeWordActive() == true)
    }

    private fun hasMicPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun makeGlassCard(): LinearLayout {
        val d = resources.displayMetrics.density
        return LinearLayout(this).apply {
            val pad = (13 * d).toInt()
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                shape = GradientDrawable.RECTANGLE
                cornerRadius = 16 * d
                setColor(Color.parseColor("#0E1626"))
                setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#1F304A"))
            }
        }
    }

    private fun makeInputBackground(): StateListDrawable {
        val d = resources.displayMetrics.density
        val normal = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 10 * d
            setColor(Color.parseColor("#070D19"))
            setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#2A3D5C"))
        }
        val focused = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 10 * d
            setColor(Color.parseColor("#0B1528"))
            setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor("#38BDF8"))
        }
        return StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), focused)
            addState(intArrayOf(), normal)
        }
    }

    private fun makeButtonStates(baseColorHex: String): StateListDrawable {
        val d = resources.displayMetrics.density
        val normalBg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 10 * d
            setColor(Color.parseColor(baseColorHex))
            setStroke((1 * d).toInt().coerceAtLeast(1), Color.parseColor("#334E73"))
        }
        val focusedBg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 10 * d
            setColor(Color.parseColor("#0EA5E9"))
            setStroke((2 * d).toInt().coerceAtLeast(2), Color.parseColor("#E0F2FE"))
        }
        return StateListDrawable().apply {
            addState(intArrayOf(android.R.attr.state_focused), focusedBg)
            addState(intArrayOf(android.R.attr.state_selected), focusedBg)
            addState(intArrayOf(android.R.attr.state_pressed), focusedBg)
            addState(intArrayOf(), normalBg)
        }
    }

    private fun makeTvButton(label: String, baseColorHex: String, onClick: () -> Unit): Button {
        val d = resources.displayMetrics.density
        return Button(this).apply {
            text = label
            isAllCaps = false
            textSize = 13f
            setTextColor(Color.parseColor("#F8FAFC"))
            background = makeButtonStates(baseColorHex)
            isFocusable = true
            isFocusableInTouchMode = true
            setPadding((14 * d).toInt(), (9 * d).toInt(), (14 * d).toInt(), (9 * d).toInt())
            setOnClickListener { onClick() }
        }
    }

    private fun makeStatusCard(
        title: String,
        badge: TextView,
        actionLabel: String,
        onClick: () -> Unit
    ): LinearLayout {
        val d = resources.displayMetrics.density
        return makeGlassCard().apply {
            orientation = LinearLayout.VERTICAL
            val titleView = TextView(context).apply {
                text = title
                textSize = 13f
                setTextColor(Color.parseColor("#E2E8F0"))
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                maxLines = 1
            }
            badge.textSize = 10f
            badge.typeface = Typeface.create("sans-serif-medium", Typeface.BOLD)
            badge.setPadding((7 * d).toInt(), (3 * d).toInt(), (7 * d).toInt(), (3 * d).toInt())
            badge.layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = (5 * d).toInt()
                bottomMargin = (8 * d).toInt()
            }
            addView(titleView)
            addView(badge)
            addView(makeTvButton(actionLabel, "#162238", onClick))
        }
    }

    private fun styleBadge(badge: TextView, granted: Boolean, optional: Boolean) {
        val text = when {
            granted -> "GRANTED"
            optional -> "OPTIONAL"
            else -> "NEEDED"
        }
        val fgColor = when {
            granted -> "#34D399"
            optional -> "#94A3B8"
            else -> "#FBBF24"
        }
        val bgColor = when {
            granted -> "#1A10B981"
            optional -> "#1A64748B"
            else -> "#1AF59E0B"
        }
        badge.text = text
        badge.setTextColor(Color.parseColor(fgColor))
        badge.background = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = 999f
            setColor(Color.parseColor(bgColor))
        }
    }

    private fun isAccessibilityEnabled(): Boolean {
        val am = getSystemService(ACCESSIBILITY_SERVICE) as AccessibilityManager
        val enabled = am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)
        return enabled.any { it.resolveInfo.serviceInfo.packageName == packageName }
    }
}
