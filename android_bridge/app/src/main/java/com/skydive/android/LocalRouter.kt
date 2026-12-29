package com.skydive.android

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.AudioManager
import android.os.BatteryManager
import org.json.JSONObject

/**
 * Zero-latency offline intent matcher for common Android device commands.
 * Mirrors Skydive's fast local path without needing a cloud round-trip.
 */
object LocalRouter {
    private var torchEnabled: Boolean = false

    private val appPackageAliases = mapOf(
        "chrome" to "com.android.chrome",
        "google chrome" to "com.android.chrome",
        "youtube" to "com.google.android.youtube",
        "whatsapp" to "com.whatsapp",
        "gmail" to "com.google.android.gm",
        "maps" to "com.google.android.apps.maps",
        "settings" to "com.android.settings",
        "camera" to "com.android.camera",
        "spotify" to "com.spotify.music",
        "discord" to "com.discord",
        "slack" to "com.Slack",
        "notes" to "com.google.android.keep",
    )

    fun matchAndExecute(context: Context, rawText: String): JSONObject? {
        val text = rawText.trim().lowercase()
        if (text.isEmpty()) return null

        return when {
            text.contains("battery") -> handleBatteryStatus(context)
            text.contains("flashlight") || text.contains("torch") -> {
                val enable = when {
                    text.contains("off") -> false
                    text.contains("on") -> true
                    else -> !torchEnabled
                }
                handleFlashlight(context, enable)
            }
            text.contains("mute") || text.contains("unmute") -> handleMuteToggle(context)
            text.contains("volume") -> handleVolume(context, text)
            text.startsWith("open ") || text.startsWith("launch ") -> {
                val name = text.removePrefix("open ").removePrefix("launch ").trim()
                if (name.isNotEmpty()) handleOpenApp(context, name) else null
            }
            else -> null
        }
    }

    fun handleBatteryStatus(context: Context): JSONObject {
        val intent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = intent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = intent?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val status = intent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1) ?: -1
        val percent = if (level >= 0 && scale > 0) (level * 100) / scale else -1
        val charging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
            status == BatteryManager.BATTERY_STATUS_FULL

        return JSONObject().apply {
            put("intent", "battery_status")
            put("ok", percent >= 0)
            put("percent", percent)
            put("charging", charging)
            put("message", if (percent >= 0) "Battery is $percent%${if (charging) " (charging)" else ""}." else "Unable to read battery level.")
        }
    }

    fun handleMuteToggle(context: Context): JSONObject {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val current = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
        val shouldMute = current > 0
        audio.adjustStreamVolume(
            AudioManager.STREAM_MUSIC,
            if (shouldMute) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE,
            AudioManager.FLAG_SHOW_UI
        )
        return JSONObject().apply {
            put("intent", "mute_toggle")
            put("ok", true)
            put("muted", shouldMute)
            put("message", if (shouldMute) "Media muted." else "Media unmuted.")
        }
    }

    fun handleVolume(context: Context, text: String): JSONObject {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        val explicitPct = Regex("""(\d{1,3})\s*%?""").find(text)?.groupValues?.get(1)?.toIntOrNull()

        val target = when {
            explicitPct != null -> ((explicitPct.coerceIn(0, 100) * max) / 100)
            text.contains("up") || text.contains("increase") || text.contains("louder") ->
                (audio.getStreamVolume(AudioManager.STREAM_MUSIC) + (max / 5).coerceAtLeast(1)).coerceAtMost(max)
            text.contains("down") || text.contains("decrease") || text.contains("quieter") ->
                (audio.getStreamVolume(AudioManager.STREAM_MUSIC) - (max / 5).coerceAtLeast(1)).coerceAtLeast(0)
            text.contains("max") -> max
            text.contains("zero") || text.contains("silent") -> 0
            else -> audio.getStreamVolume(AudioManager.STREAM_MUSIC)
        }

        audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, AudioManager.FLAG_SHOW_UI)
        val finalPct = if (max > 0) (target * 100) / max else 0
        return JSONObject().apply {
            put("intent", "volume")
            put("ok", true)
            put("volume_percent", finalPct)
            put("message", "Volume set to $finalPct%.")
        }
    }

    fun handleFlashlight(context: Context, enable: Boolean): JSONObject {
        return try {
            val cameraManager = context.getSystemService(Context.CAMERA_SERVICE) as CameraManager
            val cameraId = cameraManager.cameraIdList.firstOrNull { id ->
                cameraManager.getCameraCharacteristics(id)
                    .get(CameraCharacteristics.FLASH_INFO_AVAILABLE) == true
            } ?: return JSONObject().apply {
                put("intent", "flashlight")
                put("ok", false)
                put("error", "No flashlight available on this device.")
            }

            cameraManager.setTorchMode(cameraId, enable)
            torchEnabled = enable
            JSONObject().apply {
                put("intent", "flashlight")
                put("ok", true)
                put("enabled", enable)
                put("message", "Flashlight ${if (enable) "ON" else "OFF"}.")
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("intent", "flashlight")
                put("ok", false)
                put("error", e.message ?: "Flashlight toggle failed.")
            }
        }
    }

    fun handleOpenApp(context: Context, appNameOrPackage: String): JSONObject {
        val pm = context.packageManager
        val normalized = appNameOrPackage.trim().lowercase()
        val mappedPkg = appPackageAliases[normalized]

        val launchIntent: Intent? = when {
            mappedPkg != null -> pm.getLaunchIntentForPackage(mappedPkg)
            normalized.contains(".") -> pm.getLaunchIntentForPackage(appNameOrPackage.trim())
            else -> {
                val installed = pm.getInstalledApplications(0)
                val matched = installed.firstOrNull { info ->
                    pm.getApplicationLabel(info).toString().lowercase().contains(normalized)
                }
                matched?.let { pm.getLaunchIntentForPackage(it.packageName) }
            }
        }

        if (launchIntent == null) {
            return JSONObject().apply {
                put("intent", "open_app")
                put("ok", false)
                put("error", "App not found: $appNameOrPackage")
            }
        }

        launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(launchIntent)
        return JSONObject().apply {
            put("intent", "open_app")
            put("ok", true)
            put("app", appNameOrPackage)
            put("message", "Opened $appNameOrPackage.")
        }
    }
}
