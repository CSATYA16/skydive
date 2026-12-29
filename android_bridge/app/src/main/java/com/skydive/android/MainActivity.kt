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
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.text.InputType
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import org.java_websocket.client.WebSocketClient
import org.java_websocket.handshake.ServerHandshake
import org.json.JSONObject
import java.net.URI

/**
 * Clean dark-obsidian onboarding screen displaying live permission statuses,
 * deep links, and the compact Phase 2 Skydive Mesh **Paired Devices** card.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var a11yStatus: TextView
    private lateinit var overlayStatus: TextView
    private lateinit var notifStatus: TextView
    private lateinit var bridgeStatus: TextView
    private lateinit var pinTextView: TextView
    private lateinit var peersTextView: TextView
    private lateinit var pairedCountView: TextView
    private lateinit var clipboardSwitch: Switch
    private lateinit var testReplyView: TextView
    private var inAppRecognizer: SpeechRecognizer? = null

    private val requestMicPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) startInAppVoiceCommand()
        else testReplyView.text = "Microphone permission required for voice test."
    }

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
                text = "Phase 2 LAN Mesh · ws://0.0.0.0:8765"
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

        // 4. Paired Devices & Universal Clipboard card (Phase 2 Mesh)
        content.addView(buildPairedDevicesCard())

        // 5. Compact Test Command box (text + Mic -> offline LocalRouter + Accessibility + TTS)
        content.addView(buildTestCommandCard())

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
                window.decorView.postDelayed({ refreshStatuses() }, 400)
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

    private fun buildPairedDevicesCard(): LinearLayout {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            val pad = dp(16)
            setPadding(pad, pad, pad, pad)
            background = GradientDrawable().apply {
                cornerRadius = dp(18).toFloat()
                setColor(Color.parseColor("#0F172A"))
                setStroke(dp(1), Color.parseColor("#1E3A5F"))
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
                text = "Paired Devices"
                textSize = 15f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.WHITE)
            },
            LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        )
        pairedCountView = TextView(this).apply {
            text = "0 paired"
            textSize = 11f
            typeface = Typeface.DEFAULT_BOLD
            setTextColor(Color.parseColor("#38BDF8"))
        }
        header.addView(pairedCountView)
        card.addView(header)

        // Pairing PIN display + rotate button
        val pinRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, dp(10), 0, dp(8))
        }
        pinTextView = TextView(this).apply {
            text = "PIN: ------"
            textSize = 16f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#E0F2FE"))
        }
        val rotateBtn = styledButton("New PIN", "#1E293B", "#E2E8F0").apply {
            setOnClickListener {
                val mgr = SkydiveBridgeService.activeInstance?.meshManager
                if (mgr != null) {
                    pinTextView.text = "PIN: ${mgr.rotatePin()}"
                }
            }
        }
        pinRow.addView(pinTextView, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        pinRow.addView(rotateBtn, LinearLayout.LayoutParams(dp(92), dp(34)))
        card.addView(pinRow)

        // Discovered LAN nodes readout
        peersTextView = TextView(this).apply {
            text = "Discovered: Start bridge to scan LAN (_skydive._tcp)"
            textSize = 11.5f
            setTextColor(Color.parseColor("#94A3B8"))
            setPadding(0, 0, 0, dp(10))
        }
        card.addView(peersTextView)

        // Pair with peer host using 6-digit PIN
        val pinInput = EditText(this).apply {
            hint = "Enter peer 6-digit PIN"
            inputType = InputType.TYPE_CLASS_NUMBER
            setHintTextColor(Color.parseColor("#64748B"))
            setTextColor(Color.WHITE)
            textSize = 13f
            setPadding(dp(12), dp(8), dp(12), dp(8))
            background = GradientDrawable().apply {
                cornerRadius = dp(10).toFloat()
                setColor(Color.parseColor("#1E293B"))
            }
        }
        val pairBtn = styledButton("Pair", "#38BDF8", "#020617").apply {
            setOnClickListener {
                val pin = pinInput.text.toString().trim()
                val mgr = SkydiveBridgeService.activeInstance?.meshManager
                val firstPeer = mgr?.discoveredPeers?.values?.firstOrNull()
                if (pin.length != 6 || mgr == null || firstPeer == null) {
                    Toast.makeText(
                        this@MainActivity,
                        if (firstPeer == null) "No Skydive peer discovered on LAN yet."
                        else "Enter a valid 6-digit PIN.",
                        Toast.LENGTH_SHORT
                    ).show()
                    return@setOnClickListener
                }
                val uri = URI("ws://${firstPeer.optString("host")}:${firstPeer.optInt("port", 8765)}")
                pairWithPeer(uri, pin, mgr)
            }
        }
        val pairRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(0, 0, 0, dp(10))
        }
        pairRow.addView(pinInput, LinearLayout.LayoutParams(0, dp(40), 1f).apply { marginEnd = dp(8) })
        pairRow.addView(pairBtn, LinearLayout.LayoutParams(dp(84), dp(40)))
        card.addView(pairRow)

        // Universal Clipboard toggle
        clipboardSwitch = Switch(this).apply {
            text = "Universal Clipboard"
            setTextColor(Color.parseColor("#E2E8F0"))
            textSize = 13f
            isChecked = true
            setOnCheckedChangeListener { _, checked ->
                SkydiveBridgeService.activeInstance?.meshManager?.clipboardSyncEnabled = checked
            }
        }
        card.addView(clipboardSwitch)
        return card
    }

    private fun buildTestCommandCard(): LinearLayout {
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

        card.addView(
            TextView(this).apply {
                text = "Test Command"
                textSize = 15f
                typeface = Typeface.DEFAULT_BOLD
                setTextColor(Color.WHITE)
                setPadding(0, 0, 0, dp(8))
            }
        )

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val input = EditText(this).apply {
            hint = "Try: battery, flashlight on, mute, home"
            setHintTextColor(Color.parseColor("#64748B"))
            setTextColor(Color.WHITE)
            textSize = 13f
            isSingleLine = true
            setPadding(dp(12), dp(8), dp(12), dp(8))
            background = GradientDrawable().apply {
                cornerRadius = dp(12).toFloat()
                setColor(Color.parseColor("#1E293B"))
            }
        }

        val micBtn = styledButton("Mic", "#0EA5E9", "#020617").apply {
            setOnClickListener {
                val ok = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED
                if (ok) startInAppVoiceCommand()
                else requestMicPermission.launch(Manifest.permission.RECORD_AUDIO)
            }
        }

        val runBtn = styledButton("Run", "#38BDF8", "#020617").apply {
            setOnClickListener {
                val cmd = input.text.toString().trim()
                if (cmd.isNotEmpty()) {
                    val res = SkydiveBridgeService.executeLocalCommand(this@MainActivity, cmd)
                    testReplyView.text = res.optString("message", res.optString("error", "Done."))
                    input.setText("")
                }
            }
        }

        row.addView(micBtn, LinearLayout.LayoutParams(dp(58), dp(40)).apply { marginEnd = dp(6) })
        row.addView(input, LinearLayout.LayoutParams(0, dp(40), 1f).apply { marginEnd = dp(6) })
        row.addView(runBtn, LinearLayout.LayoutParams(dp(62), dp(40)))
        card.addView(row)

        testReplyView = TextView(this).apply {
            text = "Offline router + Accessibility + TTS ready."
            textSize = 11.5f
            setTextColor(Color.parseColor("#7DD3FC"))
            setPadding(0, dp(8), 0, 0)
        }
        card.addView(testReplyView)
        return card
    }

    private fun startInAppVoiceCommand() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            testReplyView.text = "Speech recognizer unavailable."
            return
        }
        try {
            inAppRecognizer?.destroy()
        } catch (_: Exception) {
            // Ignore.
        }
        val recognizer = SpeechRecognizer.createSpeechRecognizer(this)
        inAppRecognizer = recognizer
        recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                testReplyView.text = "Listening…"
            }

            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(error: Int) {
                testReplyView.text = "Speech error (code $error)."
            }

            override fun onResults(results: Bundle?) {
                val spoken = results
                    ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    ?.firstOrNull()
                    .orEmpty()
                if (spoken.isNotEmpty()) {
                    val res = SkydiveBridgeService.executeLocalCommand(this@MainActivity, spoken)
                    testReplyView.text = "\"$spoken\" → ${res.optString("message", res.optString("error", "Done."))}"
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

    override fun onDestroy() {
        try {
            inAppRecognizer?.destroy()
        } catch (_: Exception) {
            // Ignore.
        }
        inAppRecognizer = null
        super.onDestroy()
    }

    private fun pairWithPeer(uri: URI, pin: String, mgr: MeshManager) {
        val client = object : WebSocketClient(uri) {
            override fun onOpen(handshakedata: ServerHandshake?) {
                send(
                    JSONObject().apply {
                        put("type", "pair_request")
                        put("pin", pin)
                        put("device_id", mgr.deviceId)
                        put("device_name", mgr.deviceName)
                    }.toString()
                )
            }

            override fun onMessage(message: String?) {
                val json = try {
                    JSONObject(message ?: "{}")
                } catch (_: Exception) {
                    return
                }
                if (json.optString("type") == "pair_accept") {
                    runOnUiThread {
                        val ok = json.optBoolean("ok", false)
                        Toast.makeText(
                            this@MainActivity,
                            if (ok) "Paired with ${json.optString("device_name", "peer")}!"
                            else "Pairing rejected: ${json.optString("error", "Invalid PIN")}",
                            Toast.LENGTH_SHORT
                        ).show()
                        refreshStatuses()
                    }
                    close()
                }
            }

            override fun onClose(code: Int, reason: String?, remote: Boolean) {}
            override fun onError(ex: Exception?) {}
        }
        client.connect()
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

        val mgr = SkydiveBridgeService.activeInstance?.meshManager
        if (mgr != null) {
            pinTextView.text = "PIN: ${mgr.pairingPin}"
            pairedCountView.text = "${mgr.trustedCount()} paired"
            clipboardSwitch.isChecked = mgr.clipboardSyncEnabled
            val names = mgr.discoveredPeers.values.map {
                "${it.optString("name")} (${it.optString("host")})"
            }
            peersTextView.text = if (names.isEmpty()) {
                "Discovered: Scanning LAN (_skydive._tcp)..."
            } else {
                "Discovered: ${names.joinToString(", ")}"
            }
        } else {
            pinTextView.text = "PIN: ------"
            peersTextView.text = "Discovered: Start bridge to scan LAN (_skydive._tcp)"
        }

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
