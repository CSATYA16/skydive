package com.skydive.tv

import android.Manifest
import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.AudioManager
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.util.Base64
import android.util.DisplayMetrics
import android.view.KeyEvent
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.java_websocket.WebSocket
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.net.InetSocketAddress
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Foreground service hosting Skydive TV's standalone copilot engine:
 *  - Always-ready WakeWordEngine ("hey skydive" / "skydive") when toggled ON
 *  - Direct AudioManager media/volume & PackageManager app launching (no Accessibility required)
 *  - Built-in TextToSpeech with auto pause/resume of wake-word listening
 *  - Optional MediaProjection single-frame screen capture for AI vision Q&A
 *  - Local WebSocket bridge on ws://127.0.0.1:8766
 */
class SkydiveTvService : Service(), TextToSpeech.OnInitListener {

    private var wsServer: TvWebSocketServer? = null
    private var tts: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var wakeEngine: WakeWordEngine? = null
    private var mediaProjection: MediaProjection? = null
    private var projectionCallback: MediaProjection.Callback? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingResumeRunnable: Runnable? = null

    private var currentState: String = "IDLE"
    private var lastUserText: String = ""
    private var lastReplyText: String = "Ready"

    companion object {
        const val PORT = 8766
        const val CHANNEL_ID = "skydive_tv_bridge_channel"
        const val NOTIFICATION_ID = 2001

        const val ACTION_STATE_UPDATE = "com.skydive.tv.STATE_UPDATE"
        const val EXTRA_STATE = "state"
        const val EXTRA_USER_TEXT = "user_text"
        const val EXTRA_REPLY_TEXT = "reply_text"
        const val EXTRA_WAKE_ENABLED = "wake_enabled"

        const val PREFS_NAME = "skydive_tv_prefs"
        const val KEY_WAKE_WORD_ENABLED = "wake_word_enabled"

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var activeInstance: SkydiveTvService? = null
            private set

        @Volatile
        private var pendingProjectionResultCode: Int = 0

        @Volatile
        private var pendingProjectionData: Intent? = null

        @Volatile
        var hasScreenCaptureConsent: Boolean = false
            private set

        fun isWakeWordPrefEnabled(context: Context): Boolean {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_WAKE_WORD_ENABLED, false)
        }

        fun setWakeWordPrefEnabled(context: Context, enabled: Boolean) {
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_WAKE_WORD_ENABLED, enabled)
                .apply()
        }

        fun setProjectionGrant(resultCode: Int, data: Intent?) {
            if (resultCode == Activity.RESULT_OK && data != null) {
                pendingProjectionResultCode = resultCode
                pendingProjectionData = Intent(data)
                hasScreenCaptureConsent = true
                activeInstance?.initMediaProjectionIfPending()
            }
        }

        fun clearProjectionGrant() {
            pendingProjectionResultCode = 0
            pendingProjectionData = null
            hasScreenCaptureConsent = false
            activeInstance?.releaseMediaProjection()
        }

        fun executeLocalCommand(
            context: Context,
            rawText: String,
            speakReply: Boolean = true
        ): JSONObject {
            val svc = activeInstance
            if (svc != null) {
                return svc.runTvCommand(rawText, speakReply)
            }
            val offline = LocalTvRouter.matchAndExecute(context, rawText)
            if (offline != null) {
                val ok = offline.optBoolean("ok", false)
                val msg = offline.optString("message", "Done")
                TvOverlayHud.postState(context, if (ok) "speaking" else "error", msg)
                return offline
            }
            val fallback = JSONObject().apply {
                put("ok", false)
                put("message", "Didn't recognize \"$rawText\". Try \"help\" for commands.")
            }
            TvOverlayHud.postState(context, "error", fallback.optString("message"))
            return fallback
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        activeInstance = this

        tts = TextToSpeech(this, this).apply {
            setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) {
                    scheduleWakeResume(450L)
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    scheduleWakeResume(650L)
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    scheduleWakeResume(650L)
                }
            })
        }

        wakeEngine = WakeWordEngine(
            context = this,
            onStateChange = { state, detail ->
                emitState(state, lastUserText, detail)
            },
            onPartialTranscript = { text ->
                lastUserText = text
                emitState(currentState, text, lastReplyText)
            },
            onCommandCaptured = { command ->
                runTvCommand(command, speakReply = true)
            }
        )

        createNotificationChannel()
        val initialWake = isWakeWordPrefEnabled(this) && hasMicPermission()
        startBridgeForeground(
            includeMicrophone = initialWake,
            includeMediaProjection = false
        )

        wsServer = TvWebSocketServer(InetSocketAddress("127.0.0.1", PORT)).apply {
            isReuseAddr = true
            start()
        }

        initMediaProjectionIfPending()

        if (initialWake) {
            wakeEngine?.setWakeEnabled(true)
        } else {
            emitState("IDLE", "", "Ready")
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        initMediaProjectionIfPending()
        return START_STICKY
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            val engine = tts ?: return
            val defaultRes = engine.setLanguage(Locale.getDefault())
            if (defaultRes == TextToSpeech.LANG_MISSING_DATA ||
                defaultRes == TextToSpeech.LANG_NOT_SUPPORTED
            ) {
                engine.setLanguage(Locale.US)
            }
            engine.setSpeechRate(1.0f)
            ttsReady = true
        } else {
            ttsReady = false
        }
    }

    fun isWakeWordActive(): Boolean = wakeEngine?.isWakeEnabled() == true

    fun pauseForExternalVoice() {
        cancelPendingWakeResume()
        wakeEngine?.pauseForExternalVoice()
        emitState("LISTENING", lastUserText, "Listening...")
    }

    fun resumeAfterExternalVoice(delayMs: Long = 550L) {
        if (isWakeWordActive()) {
            scheduleWakeResume(delayMs)
        } else {
            emitState("IDLE", lastUserText, "Ready")
        }
    }

    fun getLiveSnapshot(): LiveSnapshot {
        val wakeOn = isWakeWordActive()
        val safeState = if (currentState == "WAKE_WORD" && !wakeOn) "IDLE" else currentState
        val safeReply = if (currentState == "WAKE_WORD" && !wakeOn) "Ready" else lastReplyText
        return LiveSnapshot(
            state = safeState,
            userText = lastUserText,
            replyText = safeReply,
            wakeEnabled = wakeOn
        )
    }

    data class LiveSnapshot(
        val state: String,
        val userText: String,
        val replyText: String,
        val wakeEnabled: Boolean
    )

    fun setWakeWordEnabled(enabled: Boolean): Boolean {
        if (enabled && !hasMicPermission()) {
            setWakeWordPrefEnabled(this, false)
            emitState("ERROR", lastUserText, "Grant Microphone permission for Wake Word.")
            return false
        }
        setWakeWordPrefEnabled(this, enabled)
        startBridgeForeground(
            includeMicrophone = enabled && hasMicPermission(),
            includeMediaProjection = mediaProjection != null
        )
        val result = wakeEngine?.setWakeEnabled(enabled) ?: false
        updateNotification()
        if (!result && !enabled) {
            emitState("IDLE", lastUserText, "Ready")
        }
        return result
    }

    fun startManualVoiceCommand(): Boolean {
        startBridgeForeground(
            includeMicrophone = hasMicPermission(),
            includeMediaProjection = mediaProjection != null
        )
        return wakeEngine?.startManualCommandCapture() ?: false
    }

    fun cancelVoiceCommand() {
        wakeEngine?.pauseForExternalVoice()
        resumeAfterExternalVoice(450L)
    }

    fun speak(text: String, resumeWakeAfter: Boolean = false) {
        val clean = text.trim()
        if (!ttsReady || clean.isEmpty()) {
            if (resumeWakeAfter) scheduleWakeResume(800L)
            return
        }
        wakeEngine?.pauseForSpeaking()
        if (resumeWakeAfter) {
            // Safety timer in case OEM TTS never fires UtteranceProgressListener.onDone.
            val fallbackMs = (clean.length * 75L).coerceIn(2200L, 7500L)
            scheduleWakeResume(fallbackMs)
        }
        try {
            tts?.speak(
                clean,
                TextToSpeech.QUEUE_FLUSH,
                null,
                "skydive_tv_${System.currentTimeMillis()}"
            )
        } catch (_: Exception) {
            if (resumeWakeAfter) scheduleWakeResume(600L)
        }
    }

    private fun scheduleWakeResume(delayMs: Long) {
        mainHandler.post {
            pendingResumeRunnable?.let { mainHandler.removeCallbacks(it) }
            val r = Runnable {
                pendingResumeRunnable = null
                wakeEngine?.resumeAfterSpeaking(250L)
            }
            pendingResumeRunnable = r
            mainHandler.postDelayed(r, delayMs)
        }
    }

    private fun cancelPendingWakeResume() {
        mainHandler.post {
            pendingResumeRunnable?.let { mainHandler.removeCallbacks(it) }
            pendingResumeRunnable = null
        }
    }

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) activeInstance = null
        cancelPendingWakeResume()
        wakeEngine?.destroy()
        wakeEngine = null
        releaseMediaProjection()
        try {
            wsServer?.stop(500)
        } catch (_: Exception) {
            // Ignore.
        }
        wsServer = null
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
            // Ignore.
        }
        tts = null
        ttsReady = false
        TvOverlayHud.postState(this, "hidden", "Bridge Stopped")
        super.onDestroy()
    }

    fun runTvCommand(rawText: String, speakReply: Boolean = true): JSONObject {
        val cleanInput = rawText.trim()
        lastUserText = cleanInput
        wakeEngine?.pauseForSpeaking()
        emitState("THINKING", cleanInput, "Thinking...")

        val result = LocalTvRouter.matchAndExecute(this, cleanInput) ?: JSONObject().apply {
            put("ok", false)
            put("message", "Didn't recognize \"$cleanInput\". Try play, pause, mute, open YouTube, or help.")
        }
        val state = if (result.optBoolean("ok", false)) "SPEAKING" else "ERROR"
        val msg = result.optString("message", "Done")
        emitState(state, cleanInput, msg)

        if (speakReply) {
            speak(msg, resumeWakeAfter = true)
        } else {
            scheduleWakeResume(900L)
        }

        wsServer?.broadcast(
            JSONObject().apply {
                put("type", "overlay")
                put("state", state.lowercase())
                put("label", msg)
            }.toString()
        )
        return result
    }

    private fun emitState(state: String, userText: String, replyText: String) {
        val wakeOn = isWakeWordActive()
        val requested = state.uppercase()
        // Never allow WAKE_WORD state to leak when Wake Word is OFF (single source of truth).
        val effectiveState = if (requested == "WAKE_WORD" && !wakeOn) "IDLE" else requested
        val effectiveReply = if (requested == "WAKE_WORD" && !wakeOn) "Ready" else replyText

        currentState = effectiveState
        lastUserText = userText
        lastReplyText = effectiveReply

        val hudState = when (currentState) {
            "WAKE_WORD" -> "wake_word"
            "LISTENING" -> "listening"
            "THINKING" -> "thinking"
            "SPEAKING" -> "speaking"
            "ERROR" -> "error"
            else -> "ready"
        }
        TvOverlayHud.postState(this, hudState, effectiveReply)

        val broadcast = Intent(ACTION_STATE_UPDATE).apply {
            setPackage(packageName)
            putExtra(EXTRA_STATE, currentState)
            putExtra(EXTRA_USER_TEXT, lastUserText)
            putExtra(EXTRA_REPLY_TEXT, lastReplyText)
            putExtra(EXTRA_WAKE_ENABLED, wakeOn)
        }
        sendBroadcast(broadcast)
    }

    private fun hasMicPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun startBridgeForeground(
        includeMicrophone: Boolean,
        includeMediaProjection: Boolean
    ) {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            var type = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
            if (includeMicrophone && hasMicPermission()) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            if (includeMediaProjection) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            }
            try {
                startForeground(NOTIFICATION_ID, notification, type)
            } catch (_: SecurityException) {
                // Fallback safely if OEM restricts a specific FGS subtype.
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            }
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            var type = 0
            if (includeMicrophone && hasMicPermission()) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            if (includeMediaProjection) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            }
            if (type != 0) {
                startForeground(NOTIFICATION_ID, notification, type)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun updateNotification() {
        try {
            val manager = getSystemService(NotificationManager::class.java)
            manager.notify(NOTIFICATION_ID, buildNotification())
        } catch (_: Exception) {
            // Ignore.
        }
    }

    @Synchronized
    private fun initMediaProjectionIfPending() {
        if (mediaProjection != null) return
        val code = pendingProjectionResultCode
        val data = pendingProjectionData ?: return
        if (code != Activity.RESULT_OK) return

        pendingProjectionResultCode = 0
        pendingProjectionData = null

        try {
            startBridgeForeground(
                includeMicrophone = isWakeWordActive(),
                includeMediaProjection = true
            )
            val mpm = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            val projection = mpm.getMediaProjection(code, data) ?: run {
                hasScreenCaptureConsent = false
                return
            }
            val cb = object : MediaProjection.Callback() {
                override fun onStop() {
                    releaseMediaProjection()
                }
            }
            projection.registerCallback(cb, mainHandler)
            projectionCallback = cb
            mediaProjection = projection
            hasScreenCaptureConsent = true
        } catch (_: Exception) {
            hasScreenCaptureConsent = false
            mediaProjection = null
            projectionCallback = null
        }
    }

    @Synchronized
    private fun releaseMediaProjection() {
        val proj = mediaProjection
        val cb = projectionCallback
        mediaProjection = null
        projectionCallback = null
        hasScreenCaptureConsent = false
        try {
            if (proj != null && cb != null) {
                proj.unregisterCallback(cb)
            }
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            proj?.stop()
        } catch (_: Exception) {
            // Ignore.
        }
    }

    fun captureSingleFrameBase64(maxWidth: Int = 960, quality: Int = 65): String? {
        initMediaProjectionIfPending()
        val projection = mediaProjection ?: return null

        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val metrics = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(metrics)
        val srcW = metrics.widthPixels.coerceAtLeast(1)
        val srcH = metrics.heightPixels.coerceAtLeast(1)
        val scale = if (srcW > maxWidth) maxWidth.toFloat() / srcW.toFloat() else 1f
        val dstW = (srcW * scale).toInt().coerceAtLeast(1)
        val dstH = (srcH * scale).toInt().coerceAtLeast(1)
        val densityDpi = metrics.densityDpi.coerceAtLeast(160)

        var reader: ImageReader? = null
        var display: VirtualDisplay? = null
        var encoded: String? = null
        val latch = CountDownLatch(1)

        try {
            reader = ImageReader.newInstance(dstW, dstH, PixelFormat.RGBA_8888, 2)
            reader.setOnImageAvailableListener({ ir ->
                val image = ir.acquireLatestImage() ?: return@setOnImageAvailableListener
                try {
                    val plane = image.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * dstW
                    val paddedWidth = dstW + (rowPadding / pixelStride)

                    val rawBmp = Bitmap.createBitmap(paddedWidth, dstH, Bitmap.Config.ARGB_8888)
                    rawBmp.copyPixelsFromBuffer(buffer)
                    val cropped = if (paddedWidth != dstW) {
                        Bitmap.createBitmap(rawBmp, 0, 0, dstW, dstH).also { rawBmp.recycle() }
                    } else {
                        rawBmp
                    }
                    val baos = ByteArrayOutputStream()
                    cropped.compress(Bitmap.CompressFormat.JPEG, quality.coerceIn(30, 90), baos)
                    cropped.recycle()
                    encoded = Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP)
                } catch (_: Exception) {
                    encoded = null
                } finally {
                    image.close()
                    latch.countDown()
                }
            }, mainHandler)

            display = projection.createVirtualDisplay(
                "SkydiveTvSingleFrame",
                dstW,
                dstH,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                reader.surface,
                null,
                mainHandler
            )
            latch.await(1500L, TimeUnit.MILLISECONDS)
        } catch (_: Exception) {
            encoded = null
        } finally {
            try {
                display?.release()
            } catch (_: Exception) {
                // Ignore.
            }
            try {
                reader?.close()
            } catch (_: Exception) {
                // Ignore.
            }
        }
        return encoded
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Skydive TV Bridge",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps the local Skydive TV voice & WebSocket service running"
        }
        manager.createNotificationChannel(channel)
    }

    private fun buildNotification(): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE
        )
        val mode = if (isWakeWordActive()) "Wake Word ON" else "Bridge Active"
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Skydive TV Running")
            .setContentText("$mode · ws://127.0.0.1:$PORT")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    private inner class TvWebSocketServer(addr: InetSocketAddress) : WebSocketServer(addr) {
        override fun onOpen(conn: WebSocket, handshake: ClientHandshake) {
            conn.send(
                JSONObject().apply {
                    put("type", "health")
                    put("status", "connected")
                    put("platform", "android-tv")
                    put("port", PORT)
                    put("accessibility", TvAccessibilityService.isConnected())
                    put("accessibility_optional", true)
                    put("wake_word", isWakeWordActive())
                    put("screen_capture", mediaProjection != null || hasScreenCaptureConsent)
                    put("tts_ready", ttsReady)
                    put("overlay", TvOverlayHud.isRunning)
                }.toString()
            )
        }

        override fun onClose(conn: WebSocket, code: Int, reason: String, remote: Boolean) {
            // No per-client state to tear down yet.
        }

        override fun onMessage(conn: WebSocket, message: String) {
            val req = try {
                JSONObject(message)
            } catch (_: Exception) {
                return
            }
            val id = req.optString("id", "")
            val type = req.optString("type", req.optString("tool", ""))
            val args = req.optJSONObject("args") ?: JSONObject()

            val resp = when (type) {
                "health", "ping" -> JSONObject().apply {
                    put("type", "health")
                    put("ok", true)
                    put("platform", "android-tv")
                    put("accessibility", TvAccessibilityService.isConnected())
                    put("accessibility_optional", true)
                    put("wake_word", isWakeWordActive())
                    put("screen_capture", mediaProjection != null || hasScreenCaptureConsent)
                    put("tts_ready", ttsReady)
                    put("overlay", TvOverlayHud.isRunning)
                }

                "wake_word" -> {
                    val enable = req.optBoolean("enabled", args.optBoolean("enabled", !isWakeWordActive()))
                    val active = setWakeWordEnabled(enable)
                    JSONObject().apply {
                        put("type", "wake_word")
                        put("ok", active == enable)
                        put("enabled", active)
                    }
                }

                "overlay" -> {
                    val state = req.optString("state", args.optString("state", "ready"))
                    val label = req.optString("label", args.optString("text", "Ready"))
                    TvOverlayHud.postState(this@SkydiveTvService, state, label)
                    JSONObject().apply {
                        put("type", "overlay")
                        put("ok", true)
                        put("state", state)
                    }
                }

                "speak", "tts" -> {
                    val text = req.optString("text", args.optString("text", ""))
                    if (text.isNotBlank()) {
                        emitState("SPEAKING", lastUserText, text)
                        speak(text, resumeWakeAfter = true)
                    }
                    JSONObject().apply {
                        put("type", "speak")
                        put("ok", text.isNotBlank() && ttsReady)
                        put("text", text)
                    }
                }

                "screenshot" -> {
                    val ctx = TvAccessibilityService.instance?.getMediaContext() ?: run {
                        val audio = getSystemService(AUDIO_SERVICE) as AudioManager
                        val vol = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
                        val maxVol = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
                        JSONObject().apply {
                            put("active_package", "")
                            put("volume_percent", (vol * 100) / maxVol)
                            put("muted", audio.isStreamMute(AudioManager.STREAM_MUSIC))
                            put("note", "Accessibility is optional on this TV firmware.")
                        }
                    }
                    val frameB64 = captureSingleFrameBase64()
                    JSONObject().apply {
                        put("type", "screenshot")
                        put("ok", true)
                        put("context", ctx)
                        if (frameB64 != null) {
                            put("mime_type", "image/jpeg")
                            put("image_base64", frameB64)
                        } else {
                            put("screen_capture_ready", false)
                        }
                    }
                }

                "voice_lock", "voice_lock_status" -> JSONObject().apply {
                    put("type", "voice_lock")
                    put("ok", true)
                    put("enrolled", false)
                    put("mode", "owner")
                    put("note", "Voice lock is managed on desktop nodes.")
                }

                "action" -> handleAction(
                    args.optString("action", req.optString("action", "")),
                    args
                )

                "command" -> {
                    val text = req.optString("text", args.optString("text", ""))
                    val shouldSpeak = req.optBoolean("speak", args.optBoolean("speak", true))
                    runTvCommand(text, shouldSpeak).apply { put("type", "command") }
                }

                else -> handleAction(type, args)
            }

            if (id.isNotEmpty()) resp.put("id", id)
            conn.send(resp.toString())
        }

        override fun onError(conn: WebSocket?, ex: Exception?) {
            emitState("ERROR", lastUserText, "Bridge error: ${ex?.message ?: "unknown"}")
        }

        override fun onStart() {
            // Started successfully.
        }
    }

    private fun handleAction(action: String, args: JSONObject): JSONObject {
        val normalized = action.lowercase()
        var detail = ""
        val ok = when (normalized) {
            "play" -> {
                LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_PLAY, 1)
                detail = "Resumed playback."
                true
            }
            "pause" -> {
                LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_PAUSE, 1)
                detail = "Paused."
                true
            }
            "play_pause" -> {
                LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, 1)
                detail = "Toggled play/pause."
                true
            }
            "skip_forward" -> {
                val steps = args.optInt("steps", 3).coerceIn(1, 6)
                LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, steps)
                detail = "Skipped forward."
                true
            }
            "skip_back", "rewind" -> {
                val steps = args.optInt("steps", 1).coerceIn(1, 6)
                LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_REWIND, steps)
                detail = "Rewound."
                true
            }
            "volume_up" -> {
                LocalTvRouter.adjustVolume(this, AudioManager.ADJUST_RAISE)
                detail = "Volume up."
                true
            }
            "volume_down" -> {
                LocalTvRouter.adjustVolume(this, AudioManager.ADJUST_LOWER)
                detail = "Volume down."
                true
            }
            "volume_set" -> {
                val rawPct = when {
                    args.has("percent") -> args.optInt("percent", 50)
                    args.has("volume") -> args.optInt("volume", 50)
                    else -> args.optInt("level", 50)
                }
                val applied = LocalTvRouter.setVolumePercent(this, rawPct)
                detail = "Volume set to $applied%."
                true
            }
            "mute" -> {
                val muted = LocalTvRouter.toggleMute(this)
                detail = if (muted) "Muted." else "Unmuted."
                true
            }
            "unmute" -> {
                LocalTvRouter.setMuted(this, false)
                detail = "Unmuted."
                true
            }
            "open_app" -> {
                val name = args.optString("app_name", args.optString("name", ""))
                val launched = LocalTvRouter.openApp(this, name)
                detail = if (launched) "Opening $name." else "Could not find $name on this TV."
                launched
            }
            "home" -> {
                val wentHome = LocalTvRouter.goHome(this)
                detail = if (wentHome) "Going home." else "Could not open home screen."
                wentHome
            }
            "back" -> {
                val wentBack = TvAccessibilityService.instance?.back() ?: false
                detail = if (wentBack) "Going back." else "Back requires optional Accessibility access."
                wentBack
            }
            else -> return JSONObject().apply {
                put("type", "action")
                put("ok", false)
                put("action", action)
                put("message", "Unknown TV action: $action")
            }
        }

        val label = detail.ifBlank { if (ok) "TV: $action" else "Action failed: $action" }
        emitState(if (ok) "SPEAKING" else "ERROR", lastUserText, label)
        if (args.optBoolean("speak", false)) {
            speak(label, resumeWakeAfter = true)
        }
        return JSONObject().apply {
            put("type", "action")
            put("ok", ok)
            put("action", action)
            put("message", label)
        }
    }
}
