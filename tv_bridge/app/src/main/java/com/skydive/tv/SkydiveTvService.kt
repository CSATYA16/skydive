package com.skydive.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import androidx.core.app.NotificationCompat
import org.java_websocket.WebSocket
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject
import java.net.InetSocketAddress

/**
 * Foreground service hosting Skydive TV's local WebSocket bridge on ws://127.0.0.1:8766.
 * Speaks the shared Skydive JSON envelope: health, action, screenshot, overlay, voice_lock.
 */
class SkydiveTvService : Service() {

    private var wsServer: TvWebSocketServer? = null

    companion object {
        const val PORT = 8766
        const val CHANNEL_ID = "skydive_tv_bridge_channel"
        const val NOTIFICATION_ID = 2001

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var activeInstance: SkydiveTvService? = null
            private set

        fun executeLocalCommand(context: Context, rawText: String): JSONObject {
            val svc = activeInstance
            if (svc != null) {
                return svc.runTvCommand(rawText)
            }
            val offline = LocalTvRouter.matchAndExecute(context, rawText)
            if (offline != null) {
                TvOverlayHud.postState(
                    context,
                    if (offline.optBoolean("ok", false)) "speaking" else "error",
                    offline.optString("message", "Done")
                )
                return offline
            }
            return JSONObject().apply {
                put("ok", false)
                put("message", "Start Bridge to execute TV commands.")
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        activeInstance = this

        createNotificationChannel()
        startForeground(NOTIFICATION_ID, buildNotification())

        wsServer = TvWebSocketServer(InetSocketAddress("127.0.0.1", PORT)).apply {
            isReuseAddr = true
            start()
        }

        TvOverlayHud.postState(this, "idle", "Bridge Active · :$PORT")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        if (activeInstance === this) activeInstance = null
        try {
            wsServer?.stop(500)
        } catch (_: Exception) {
            // Ignore.
        }
        wsServer = null
        TvOverlayHud.postState(this, "hidden", "Bridge Stopped")
        super.onDestroy()
    }

    fun runTvCommand(rawText: String): JSONObject {
        val result = LocalTvRouter.matchAndExecute(this, rawText) ?: JSONObject().apply {
            put("ok", false)
            put("message", "Unrecognized local TV command: $rawText")
        }
        val state = if (result.optBoolean("ok", false)) "speaking" else "error"
        val msg = result.optString("message", "Done")
        TvOverlayHud.postState(this, state, msg)
        wsServer?.broadcast(
            JSONObject().apply {
                put("type", "overlay")
                put("state", state)
                put("label", msg)
            }.toString()
        )
        return result
    }

    private fun createNotificationChannel() {
        val manager = getSystemService(NotificationManager::class.java)
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Skydive TV Bridge",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Keeps the local Skydive TV WebSocket bridge running"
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
            .setContentTitle("Skydive TV Bridge Running")
            .setContentText("Listening locally on ws://127.0.0.1:$PORT")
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
                    put("overlay", TvOverlayHud.isRunning)
                }

                "overlay" -> {
                    val state = req.optString("state", args.optString("state", "idle"))
                    val label = req.optString("label", args.optString("text", "Skydive TV"))
                    TvOverlayHud.postState(this@SkydiveTvService, state, label)
                    JSONObject().apply {
                        put("type", "overlay")
                        put("ok", true)
                        put("state", state)
                    }
                }

                "screenshot" -> {
                    // Provide structured active TV app & media context (no silent screen recording).
                    val ctx = TvAccessibilityService.instance?.getMediaContext() ?: JSONObject().apply {
                        put("active_package", "")
                        put("note", "Enable Accessibility for TV media context.")
                    }
                    JSONObject().apply {
                        put("type", "screenshot")
                        put("ok", true)
                        put("context", ctx)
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
                    runTvCommand(text).apply { put("type", "command") }
                }

                else -> handleAction(type, args)
            }

            if (id.isNotEmpty()) resp.put("id", id)
            conn.send(resp.toString())
        }

        override fun onError(conn: WebSocket?, ex: Exception?) {
            TvOverlayHud.postState(
                this@SkydiveTvService,
                "error",
                "Bridge error: ${ex?.message ?: "unknown"}"
            )
        }

        override fun onStart() {
            // Started successfully.
        }
    }

    private fun handleAction(action: String, args: JSONObject): JSONObject {
        val acc = TvAccessibilityService.instance
        val ok = when (action.lowercase()) {
            "home" -> acc?.home() ?: false
            "back" -> acc?.back() ?: false
            "play_pause", "play", "pause" -> {
                if (acc != null) acc.playPause()
                else {
                    LocalTvRouter.dispatchMediaKey(this, android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, 1)
                    true
                }
            }
            "skip_forward" -> {
                val steps = args.optInt("steps", 3).coerceIn(1, 6)
                if (acc != null) acc.skipForward(steps)
                else {
                    LocalTvRouter.dispatchMediaKey(this, android.view.KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, steps)
                    true
                }
            }
            "skip_back", "rewind" -> {
                val steps = args.optInt("steps", 1).coerceIn(1, 6)
                if (acc != null) acc.skipBack(steps)
                else {
                    LocalTvRouter.dispatchMediaKey(this, android.view.KeyEvent.KEYCODE_MEDIA_REWIND, steps)
                    true
                }
            }
            "volume_up" -> {
                LocalTvRouter.adjustVolume(this, android.media.AudioManager.ADJUST_RAISE)
                true
            }
            "volume_down" -> {
                LocalTvRouter.adjustVolume(this, android.media.AudioManager.ADJUST_LOWER)
                true
            }
            "mute" -> {
                LocalTvRouter.toggleMute(this)
                true
            }
            "open_app" -> {
                val name = args.optString("app_name", args.optString("name", ""))
                LocalTvRouter.openApp(this, name)
            }
            else -> return JSONObject().apply {
                put("type", "action")
                put("ok", false)
                put("action", action)
                put("message", "Unknown TV action: $action")
            }
        }

        val label = if (ok) "TV: $action" else "Enable Accessibility for $action"
        TvOverlayHud.postState(this, if (ok) "speaking" else "error", label)
        return JSONObject().apply {
            put("type", "action")
            put("ok", ok)
            put("action", action)
            put("message", label)
        }
    }
}
