package com.skydive.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.java_websocket.WebSocket
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject
import java.net.InetSocketAddress

/**
 * Foreground service hosting Skydive's local WebSocket bridge on 127.0.0.1:8765.
 * Mirrors the JSON envelope used by `mac_bridge` and `win_bridge`:
 *   - `health`
 *   - `action`
 *   - `screenshot`
 *   - `overlay`
 *   - `voice_lock`
 */
class SkydiveBridgeService : Service() {

    private var wsServer: BridgeWebSocketServer? = null
    private var listeningState: Boolean = false

    companion object {
        const val PORT = 8765
        const val CHANNEL_ID = "skydive_bridge_channel"
        const val NOTIFICATION_ID = 1001

        @Volatile
        var isRunning: Boolean = false
            private set
    }

    private val orbReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == FloatingOrbService.ACTION_TOGGLE_STATE) {
                listeningState = intent.getBooleanExtra("listening", false)
                wsServer?.broadcastEvent(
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
        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())

        val filter = IntentFilter(FloatingOrbService.ACTION_TOGGLE_STATE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(orbReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(orbReceiver, filter)
        }

        wsServer = BridgeWebSocketServer(InetSocketAddress("127.0.0.1", PORT)).apply {
            isReuseAddr = true
            start()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        try {
            unregisterReceiver(orbReceiver)
        } catch (_: Exception) {
            // Ignore.
        }
        try {
            wsServer?.stop(500)
        } catch (_: Exception) {
            // Ignore.
        }
        wsServer = null
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Skydive Bridge",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps Skydive local WebSocket bridge active"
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
            .setContentTitle("Skydive Bridge Running")
            .setContentText("Listening locally on ws://127.0.0.1:$PORT")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    private inner class BridgeWebSocketServer(addr: InetSocketAddress) : WebSocketServer(addr) {
        override fun onOpen(conn: WebSocket, handshake: ClientHandshake) {
            conn.send(
                JSONObject().apply {
                    put("type", "health")
                    put("status", "connected")
                    put("platform", "android")
                    put("accessibility", SkydiveAccessibilityService.isConnected())
                }.toString()
            )
        }

        override fun onClose(conn: WebSocket, code: Int, reason: String, remote: Boolean) {
            // No-op.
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

            val response = when (type) {
                "health" -> JSONObject().apply {
                    put("type", "health")
                    put("ok", true)
                    put("platform", "android")
                    put("accessibility", SkydiveAccessibilityService.isConnected())
                    put("overlay", FloatingOrbService.isRunning)
                    put("listening", listeningState)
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
            // Logged internally by WebSocketServer.
        }

        override fun onStart() {
            // Ready on 127.0.0.1:8765.
        }

        fun broadcastEvent(payload: JSONObject) {
            broadcast(payload.toString())
        }
    }

    private fun handleAction(args: JSONObject): JSONObject {
        val action = args.optString("action", args.optString("command", "")).lowercase()
        val a11y = SkydiveAccessibilityService.instance

        // First try zero-latency offline device commands (battery, flashlight, volume, mute, open_app).
        val textCommand = args.optString("text", "")
        if (textCommand.isNotEmpty() && action.isEmpty()) {
            LocalRouter.matchAndExecute(this, textCommand)?.let { return it }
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
}
