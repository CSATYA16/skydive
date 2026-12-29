package com.skydive.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.IBinder
import android.speech.tts.TextToSpeech
import androidx.core.app.NotificationCompat
import org.java_websocket.WebSocket
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject
import java.net.InetSocketAddress
import java.util.Collections
import java.util.Locale

/**
 * Foreground service hosting Skydive's LAN WebSocket bridge on 0.0.0.0:8765.
 *
 * Phase 2 Mesh:
 *  - Advertises & discovers `_skydive._tcp.` via Android NsdManager.
 *  - Requires one-time 6-digit PIN pairing (`pair_request` / `pair_accept`)
 *    or a trusted Keystore token (`auth`) for all non-loopback LAN clients.
 *  - Syncs plain-text clipboard via `clipboard_sync` with hash deduplication.
 */
class SkydiveBridgeService : Service(), TextToSpeech.OnInitListener {

    private var wsServer: BridgeWebSocketServer? = null
    private var clipboardManager: ClipboardManager? = null
    private var tts: TextToSpeech? = null
    private var ttsReady: Boolean = false
    private var listeningState: Boolean = false
    lateinit var meshManager: MeshManager
        private set

    private val authenticatedSockets: MutableSet<WebSocket> =
        Collections.newSetFromMap(java.util.concurrent.ConcurrentHashMap())

    companion object {
        const val PORT = 8765
        const val CHANNEL_ID = "skydive_bridge_channel"
        const val NOTIFICATION_ID = 1001

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var activeInstance: SkydiveBridgeService? = null
            private set

        /**
         * Shared entry point for FloatingOrbService and MainActivity Test Command box.
         * Routes through LocalRouter + Accessibility + TTS with zero cloud dependency.
         */
        fun executeLocalCommand(context: Context, rawText: String): JSONObject {
            val svc = activeInstance
            if (svc != null) {
                return svc.runCommandAndSpeak(rawText)
            }
            val offline = LocalRouter.matchAndExecute(context, rawText)
            if (offline != null) return offline
            return JSONObject().apply {
                put("ok", false)
                put("message", "Start Bridge for Accessibility commands.")
            }
        }
    }

    private val clipListener = ClipboardManager.OnPrimaryClipChangedListener {
        val cm = clipboardManager ?: return@OnPrimaryClipChangedListener
        val text = cm.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
        if (meshManager.shouldSyncLocalClipboard(text)) {
            val payload = JSONObject().apply {
                put("type", "clipboard_sync")
                put("text", text)
                put("ts", System.currentTimeMillis())
                put("origin", meshManager.deviceId)
            }
            wsServer?.broadcastToAuthenticated(payload)
        }
    }

    private val orbReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == FloatingOrbService.ACTION_TOGGLE_STATE) {
                listeningState = intent.getBooleanExtra("listening", false)
                wsServer?.broadcastToAuthenticated(
                    JSONObject().apply {
                        put("type", "overlay")
                        put("state", if (listeningState) "listening" else "idle")
                    }
                )
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        activeInstance = this
        meshManager = MeshManager(this, PORT)
        meshManager.startMdns()
        tts = TextToSpeech(this, this)

        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())

        clipboardManager = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        clipboardManager?.addPrimaryClipChangedListener(clipListener)

        val filter = IntentFilter(FloatingOrbService.ACTION_TOGGLE_STATE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(orbReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(orbReceiver, filter)
        }

        // Bind to 0.0.0.0:8765 so paired desktop devices on LAN / hotspot can connect.
        wsServer = BridgeWebSocketServer(InetSocketAddress("0.0.0.0", PORT)).apply {
            isReuseAddr = true
            start()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) activeInstance = null
        try {
            clipboardManager?.removePrimaryClipChangedListener(clipListener)
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            unregisterReceiver(orbReceiver)
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            meshManager.stopMdns()
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            wsServer?.stop(500)
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
            // Ignore.
        }
        tts = null
        ttsReady = false
        wsServer = null
        authenticatedSockets.clear()
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Skydive Bridge",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps Skydive LAN WebSocket mesh active"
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
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Skydive Mesh Running")
            .setContentText("LAN ws://0.0.0.0:$PORT · PIN ${meshManager.pairingPin}")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    private fun isLoopback(conn: WebSocket): Boolean {
        val host = conn.remoteSocketAddress?.address?.hostAddress.orEmpty()
        return host == "127.0.0.1" || host == "::1" || host.startsWith("127.")
    }

    private inner class BridgeWebSocketServer(addr: InetSocketAddress) : WebSocketServer(addr) {
        override fun onOpen(conn: WebSocket, handshake: ClientHandshake) {
            val local = isLoopback(conn)
            if (local) {
                authenticatedSockets.add(conn)
            }
            conn.send(
                JSONObject().apply {
                    put("type", "health")
                    put("status", "connected")
                    put("platform", "android")
                    put("auth_required", !local)
                    put("accessibility", SkydiveAccessibilityService.isConnected())
                }.toString()
            )
        }

        override fun onClose(conn: WebSocket, code: Int, reason: String, remote: Boolean) {
            authenticatedSockets.remove(conn)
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

            // One-time 6-digit PIN pairing handshake (always reachable before auth).
            if (type == "pair_request") {
                val resp = meshManager.handlePairRequest(req)
                if (resp.optBoolean("ok", false)) {
                    authenticatedSockets.add(conn)
                }
                if (id.isNotEmpty()) resp.put("id", id)
                conn.send(resp.toString())
                return
            }

            if (type == "auth") {
                val ok = meshManager.verifyToken(req.optString("token", ""))
                if (ok) authenticatedSockets.add(conn)
                conn.send(
                    JSONObject().apply {
                        put("type", "auth_ok")
                        put("ok", ok)
                        if (!ok) put("error", "Invalid or unknown peer token")
                    }.toString()
                )
                return
            }

            // Strictly reject unauthenticated non-loopback LAN clients.
            if (!authenticatedSockets.contains(conn)) {
                conn.send(
                    JSONObject().apply {
                        put("type", "auth_required")
                        put("ok", false)
                        put("error", "Pair with 6-digit PIN first.")
                    }.toString()
                )
                return
            }

            if (type == "clipboard_sync") {
                val origin = req.optString("origin", "")
                val text = req.optString("text", "")
                if (meshManager.acceptRemoteClipboard(origin, text)) {
                    clipboardManager?.setPrimaryClip(ClipData.newPlainText("Skydive", text))
                    broadcastToAuthenticated(req, exclude = conn)
                }
                return
            }

            val response = when (type) {
                "health" -> JSONObject().apply {
                    put("type", "health")
                    put("ok", true)
                    put("platform", "android")
                    put("accessibility", SkydiveAccessibilityService.isConnected())
                    put("overlay", FloatingOrbService.isRunning)
                    put("listening", listeningState)
                    put("mesh", meshManager.getStatusJson())
                }
                "action" -> handleAction(args)
                "screenshot" -> {
                    val snap = SkydiveAccessibilityService.instance?.getScreenSnapshot()
                        ?: JSONObject().put("error", "Accessibility service not enabled.")
                    JSONObject().apply {
                        put("type", "screenshot")
                        put("data", snap)
                    }
                }
                "overlay" -> {
                    listeningState = args.optString("state", "idle") == "listening"
                    JSONObject().apply {
                        put("type", "overlay")
                        put("ok", true)
                        put("state", if (listeningState) "listening" else "idle")
                    }
                }
                "voice_lock" -> JSONObject().apply {
                    put("type", "voice_lock")
                    put("enrolled", false)
                    put("enabled", false)
                    put("status", "unenrolled")
                    put("note", "Voice biometrics planned for Android Phase 2.")
                }
                else -> JSONObject().apply {
                    put("type", "error")
                    put("error", "Unknown message type: $type")
                }
            }

            if (id.isNotEmpty()) {
                response.put("id", id)
            }
            conn.send(response.toString())
        }

        override fun onError(conn: WebSocket?, ex: Exception) {
            // Handled cleanly by WebSocketServer.
        }

        override fun onStart() {
            // Ready on 0.0.0.0:8765.
        }

        fun broadcastToAuthenticated(payload: JSONObject, exclude: WebSocket? = null) {
            val encoded = payload.toString()
            authenticatedSockets.forEach { ws ->
                if (ws !== exclude && ws.isOpen) {
                    try {
                        ws.send(encoded)
                    } catch (_: Exception) {
                        // Ignore stale socket.
                    }
                }
            }
        }
    }

    private fun handleAction(args: JSONObject): JSONObject {
        val action = args.optString("action", args.optString("command", "")).lowercase()
        val a11y = SkydiveAccessibilityService.instance

        val textCommand = args.optString("text", "")
        if (textCommand.isNotEmpty() && action.isEmpty()) {
            return runCommandAndSpeak(textCommand)
        }

        return when (action) {
            "battery_status" -> LocalRouter.handleBatteryStatus(this)
            "mute_toggle" -> LocalRouter.handleMuteToggle(this)
            "volume" -> LocalRouter.handleVolume(this, args.optString("value", "up"))
            "flashlight" -> LocalRouter.handleFlashlight(this, args.optBoolean("enabled", true))
            "open_app" -> LocalRouter.handleOpenApp(this, args.optString("app_name", ""))
            "click_text" -> JSONObject().apply {
                put("ok", a11y?.clickText(args.optString("text", "")) == true)
                put("action", "click_text")
            }
            "scroll" -> JSONObject().apply {
                put("ok", a11y?.performScroll(args.optString("direction", "down")) == true)
                put("action", "scroll")
            }
            "home" -> JSONObject().apply {
                put("ok", a11y?.goHome() == true)
                put("action", "home")
            }
            "back" -> JSONObject().apply {
                put("ok", a11y?.goBack() == true)
                put("action", "back")
            }
            else -> JSONObject().apply {
                put("ok", false)
                put("error", "Unsupported Android action: $action")
            }
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            val langRes = tts?.setLanguage(Locale.getDefault())
            ttsReady = langRes != TextToSpeech.LANG_MISSING_DATA &&
                langRes != TextToSpeech.LANG_NOT_SUPPORTED
        }
    }

    fun speak(text: String) {
        val clean = text.trim()
        if (!ttsReady || clean.isEmpty()) return
        try {
            tts?.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "skydive_${System.currentTimeMillis()}")
        } catch (_: Exception) {
            // Ignore TTS playback failure.
        }
    }

    fun runCommandAndSpeak(rawText: String): JSONObject {
        val cleaned = rawText.trim()
        if (cleaned.isEmpty()) {
            return JSONObject().apply {
                put("ok", false)
                put("message", "Say or type a command.")
            }
        }

        // 1. Zero-latency offline device intents (battery, mute, volume, flashlight, open_app).
        LocalRouter.matchAndExecute(this, cleaned)?.let { res ->
            val msg = res.optString("message", res.optString("error", "Done."))
            speak(msg)
            return res
        }

        // 2. Accessibility UI actions (click_text, scroll, home, back, read screen).
        val lower = cleaned.lowercase()
        val a11y = SkydiveAccessibilityService.instance
        val result: JSONObject = when {
            lower == "home" || lower.contains("go home") -> {
                val ok = a11y?.goHome() == true
                JSONObject().apply {
                    put("ok", ok)
                    put("intent", "home")
                    put("message", if (ok) "Going home." else "Enable Accessibility to go Home.")
                }
            }
            lower == "back" || lower.contains("go back") -> {
                val ok = a11y?.goBack() == true
                JSONObject().apply {
                    put("ok", ok)
                    put("intent", "back")
                    put("message", if (ok) "Going back." else "Enable Accessibility to go Back.")
                }
            }
            lower.contains("scroll up") -> {
                val ok = a11y?.performScroll("up") == true
                JSONObject().apply {
                    put("ok", ok)
                    put("intent", "scroll")
                    put("message", if (ok) "Scrolling up." else "Enable Accessibility to scroll.")
                }
            }
            lower.contains("scroll down") || lower == "scroll" -> {
                val ok = a11y?.performScroll("down") == true
                JSONObject().apply {
                    put("ok", ok)
                    put("intent", "scroll")
                    put("message", if (ok) "Scrolling down." else "Enable Accessibility to scroll.")
                }
            }
            lower.startsWith("click ") || lower.startsWith("tap ") -> {
                val target = cleaned.substringAfter(" ").trim()
                val ok = a11y?.clickText(target) == true
                JSONObject().apply {
                    put("ok", ok)
                    put("intent", "click_text")
                    put("message", if (ok) "Clicked $target." else "Couldn't find \"$target\" on screen.")
                }
            }
            lower.contains("read screen") || lower.contains("what's on screen") -> {
                val snap = a11y?.getScreenSnapshot()
                val count = snap?.optInt("node_count", 0) ?: 0
                val pkg = snap?.optString("active_package", "").orEmpty()
                JSONObject().apply {
                    put("ok", snap != null)
                    put("intent", "read_screen")
                    put(
                        "message",
                        if (snap != null) "Active app $pkg with $count text nodes."
                        else "Enable Accessibility to read screen."
                    )
                }
            }
            else -> JSONObject().apply {
                put("ok", false)
                put("intent", "unmatched")
                put("message", "No offline command matched \"$cleaned\".")
            }
        }

        speak(result.optString("message", ""))
        return result
    }
}
