package com.skydive.tv

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.media.AudioManager
import android.net.Uri
import android.os.BatteryManager
import android.os.SystemClock
import android.provider.Settings
import android.view.KeyEvent
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Zero-latency offline intent matcher for common Android TV / Google TV commands.
 * Runs fully locally without cloud calls or AccessibilityService.
 */
object LocalTvRouter {

    /**
     * Optional hook for wiring an AI / LLM Q&A backend when no offline command matches.
     */
    @Volatile
    var aiFallbackHandler: ((String) -> String?)? = null

    private val APP_PACKAGES: Map<String, List<String>> = mapOf(
        "youtube" to listOf("com.google.android.youtube.tv", "com.google.android.youtube"),
        "netflix" to listOf("com.netflix.ninja", "com.netflix.mediaclient"),
        "prime video" to listOf("com.amazon.amazonvideo.livingroom", "com.amazon.avod.thirdpartyclient"),
        "amazon prime" to listOf("com.amazon.amazonvideo.livingroom", "com.amazon.avod.thirdpartyclient"),
        "prime" to listOf("com.amazon.amazonvideo.livingroom", "com.amazon.avod.thirdpartyclient"),
        "disney+" to listOf("com.disney.disneyplus"),
        "disney plus" to listOf("com.disney.disneyplus"),
        "disney" to listOf("com.disney.disneyplus"),
        "hotstar" to listOf("in.startv.hotstar"),
        "jiotv+" to listOf("com.jio.jioplay.tv", "com.jio.media.jiotv", "com.jio.media.jiotvplus", "com.jiotv.plus"),
        "jiotv plus" to listOf("com.jio.jioplay.tv", "com.jio.media.jiotv", "com.jio.media.jiotvplus", "com.jiotv.plus"),
        "jiotv" to listOf("com.jio.jioplay.tv", "com.jio.media.jiotv", "com.jio.media.jiotvplus", "com.jiotv.plus"),
        "jio tv" to listOf("com.jio.jioplay.tv", "com.jio.media.jiotv", "com.jio.media.jiotvplus", "com.jiotv.plus"),
        "jiocinema" to listOf("com.jio.media.ondemand"),
        "jiohotstar" to listOf("in.startv.hotstar"),
        "spotify" to listOf("com.spotify.tv.android", "com.spotify.music"),
        "twitch" to listOf("tv.twitch.android.app"),
        "plex" to listOf("com.plexapp.android"),
        "hbo" to listOf("com.wbd.stream", "com.hbo.hbonow"),
        "max" to listOf("com.wbd.stream"),
        "chrome" to listOf("com.android.chrome"),
        "settings" to listOf("com.android.tv.settings", "com.android.settings")
    )

    fun matchAndExecute(context: Context, rawText: String): JSONObject? {
        val text = rawText.trim().lowercase()
        if (text.isEmpty()) return null

        // Navigation (Home works via HOME intent even without AccessibilityService)
        if (text == "home" || text == "go home" || text.contains("home screen")) {
            val ok = goHome(context)
            return result(ok, if (ok) "Going home." else "Could not open home screen.", "home")
        }
        if (text == "back" || text == "go back") {
            val ok = TvAccessibilityService.instance?.back() ?: false
            return result(ok, if (ok) "Going back." else "Back requires optional Accessibility access.", "back")
        }

        // Skip forward / backward (supports "skip 30s", "fast forward", "rewind 10s", etc.)
        if (text.contains("skip forward") || text.contains("skip ahead") || text.contains("fast forward") ||
            Regex("""\bskip\s+(\d+)\s*s""").containsMatchIn(text) ||
            Regex("""\bforward\s+(\d+)\s*s""").containsMatchIn(text)
        ) {
            val secs = extractSeconds(text) ?: 30
            val steps = (secs / 10).coerceIn(1, 6)
            dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, steps)
            return result(true, "Skipped forward ${secs}s.", "skip_forward")
        }

        if (text.contains("skip back") || text.contains("rewind") || text.contains("go back 10") ||
            text.contains("go back 30") || Regex("""\bback\s+(\d+)\s*s""").containsMatchIn(text)
        ) {
            val secs = extractSeconds(text) ?: 10
            val steps = (secs / 10).coerceIn(1, 6)
            dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_REWIND, steps)
            return result(true, "Rewound ${secs}s.", "skip_back")
        }

        // Play / Pause
        if (text == "pause" || text == "pause it" || text == "pause video" || text == "stop playing") {
            dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_PAUSE, 1)
            return result(true, "Paused.", "pause")
        }
        if (text == "play" || text == "resume" || text == "continue playing" || text == "unpause") {
            dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_PLAY, 1)
            return result(true, "Resumed playback.", "play")
        }
        if (text.contains("play pause") || text.contains("play/pause") || text.contains("toggle playback")) {
            dispatchMediaKey(context, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, 1)
            return result(true, "Toggled play/pause.", "play_pause")
        }

        // Mute / Unmute
        if (text.contains("unmute")) {
            setMuted(context, false)
            return result(true, "Unmuted.", "unmute")
        }
        if (text.contains("mute")) {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val currentlyMuted = audio.isStreamMute(AudioManager.STREAM_MUSIC)
            setMuted(context, !currentlyMuted)
            return result(true, if (!currentlyMuted) "Muted." else "Unmuted.", "mute")
        }

        // Volume up / down / explicit percent
        if (text.contains("volume") || text.contains("vol ") || text == "vol+" || text == "vol-" ||
            text.contains("louder") || text.contains("quieter")
        ) {
            val pctMatch = Regex("""(\d{1,3})\s*%?""").find(text)

            if (text.contains("up") || text.contains("louder") || text == "vol+") {
                adjustVolume(context, AudioManager.ADJUST_RAISE)
                return result(true, "Volume up.", "volume_up")
            }
            if (text.contains("down") || text.contains("quieter") || text == "vol-") {
                adjustVolume(context, AudioManager.ADJUST_LOWER)
                return result(true, "Volume down.", "volume_down")
            }
            if (pctMatch != null) {
                val pct = pctMatch.groupValues[1].toInt().coerceIn(0, 100)
                setVolumePercent(context, pct)
                return result(true, "Volume set to $pct%.", "volume_set")
            }
        }

        // Open apps ("open youtube", "launch netflix", "open settings", etc.)
        val openPrefixes = listOf("open ", "launch ", "start ", "switch to ")
        val matchedPrefix = openPrefixes.firstOrNull { text.startsWith(it) }
        if (matchedPrefix != null) {
            val appQuery = text.removePrefix(matchedPrefix).trim()
            if (appQuery.isNotEmpty()) {
                val ok = openApp(context, appQuery)
                val displayName = appQuery.replaceFirstChar { it.uppercase() }
                return result(
                    ok,
                    if (ok) "Opening $displayName." else "Could not find $displayName on this TV.",
                    "open_app"
                )
            }
        }

        // Conversational & utility commands (time, date, battery/status, volume, apps, help)
        if (text.contains("what time") || text == "time" || text.contains("time is it") ||
            text.contains("current time")
        ) {
            val formatted = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date())
            return result(true, "It's $formatted.", "time")
        }
        if (text.contains("what date") || text.contains("today's date") || text == "date" ||
            text.contains("what day")
        ) {
            val formatted = SimpleDateFormat("EEEE, d MMMM yyyy", Locale.getDefault()).format(Date())
            return result(true, "Today is $formatted.", "date")
        }
        if (text.contains("current volume") || text.contains("what is the volume") ||
            text.contains("how loud") || text == "volume"
        ) {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val cur = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val pct = (cur * 100) / max
            val muted = audio.isStreamMute(AudioManager.STREAM_MUSIC)
            val msg = if (muted) "Volume is muted ($pct%)." else "Volume is at $pct%."
            return result(true, msg, "volume_status")
        }
        if (text.contains("battery") || text.contains("tv status") || text == "status" ||
            text.contains("system status")
        ) {
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val cur = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
            val pct = (cur * 100) / max
            val battIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val level = battIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val scale = battIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            val powerPart = if (level >= 0 && scale > 0) {
                "Battery ${(level * 100) / scale}%"
            } else {
                "AC powered"
            }
            val muted = if (audio.isStreamMute(AudioManager.STREAM_MUSIC)) "muted" else "vol $pct%"
            return result(true, "$powerPart · $muted · Skydive TV ready.", "status")
        }
        if (text.contains("list apps") || text.contains("installed apps") ||
            text.contains("what apps") || text == "apps"
        ) {
            val apps = listLaunchableApps(context, limit = 8)
            val msg = if (apps.isNotEmpty()) {
                "Apps: ${apps.joinToString(", ")}."
            } else {
                "No launchable apps detected."
            }
            return result(true, msg, "list_apps")
        }
        if (text == "help" || text.contains("what can you do") || text == "commands") {
            return result(
                true,
                "Try play, pause, skip 30s, mute, volume 40%, open YouTube, Netflix, Hotstar, time, date, or list apps.",
                "help"
            )
        }

        // Optional AI / LLM fallback hook
        val aiAnswer = try {
            aiFallbackHandler?.invoke(rawText)
        } catch (_: Exception) {
            null
        }
        if (!aiAnswer.isNullOrBlank()) {
            return JSONObject().apply {
                put("ok", true)
                put("action", "ai_reply")
                put("message", aiAnswer.trim())
                put("offline", false)
            }
        }

        return null
    }

    fun listLaunchableApps(context: Context, limit: Int = 8): List<String> {
        val pm = context.packageManager
        val names = linkedSetOf<String>()
        val installed = pm.getInstalledApplications(0)
        for (info in installed) {
            val isSystem = (info.flags and ApplicationInfo.FLAG_SYSTEM) != 0
            val launch = pm.getLeanbackLaunchIntentForPackage(info.packageName)
                ?: if (!isSystem) pm.getLaunchIntentForPackage(info.packageName) else null
            if (launch != null && info.packageName != context.packageName) {
                val label = pm.getApplicationLabel(info).toString().trim()
                if (label.isNotEmpty()) names.add(label)
            }
            if (names.size >= limit) break
        }
        return names.toList()
    }

    fun dispatchMediaKey(context: Context, keyCode: Int, repeats: Int = 1) {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        repeat(repeats.coerceIn(1, 6)) {
            val now = SystemClock.uptimeMillis()
            audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_DOWN, keyCode, 0))
            audio.dispatchMediaKeyEvent(KeyEvent(now, now, KeyEvent.ACTION_UP, keyCode, 0))
        }
    }

    fun adjustVolume(context: Context, direction: Int) {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audio.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI)
    }

    fun setVolumePercent(context: Context, percent: Int): Int {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val clamped = percent.coerceIn(0, 100)
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)
        val target = ((clamped / 100.0) * max).toInt().coerceIn(0, max)
        audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, AudioManager.FLAG_SHOW_UI)
        return clamped
    }

    fun toggleMute(context: Context): Boolean {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val nextMute = !audio.isStreamMute(AudioManager.STREAM_MUSIC)
        setMuted(context, nextMute)
        return nextMute
    }

    fun setMuted(context: Context, mute: Boolean) {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audio.adjustStreamVolume(
            AudioManager.STREAM_MUSIC,
            if (mute) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE,
            AudioManager.FLAG_SHOW_UI
        )
    }

    fun goHome(context: Context): Boolean {
        if (TvAccessibilityService.instance?.home() == true) {
            return true
        }
        return try {
            val homeIntent = Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_HOME)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(homeIntent)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun openApp(context: Context, query: String): Boolean {
        val normalized = query.trim().lowercase()
        val pm = context.packageManager

        if (normalized == "settings" || normalized == "tv settings") {
            return try {
                val intent = Intent(Settings.ACTION_SETTINGS).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }

        // Known TV app aliases first
        val candidates = APP_PACKAGES.entries
            .firstOrNull { (k, _) -> normalized == k || normalized.contains(k) }
            ?.value
            ?: emptyList()

        for (pkg in candidates) {
            val launch = pm.getLeanbackLaunchIntentForPackage(pkg)
                ?: pm.getLaunchIntentForPackage(pkg)
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(launch)
                return true
            }
        }

        // Fallback: search installed apps by label
        val installed = pm.getInstalledApplications(0)
        val match = installed.firstOrNull { appInfo ->
            val label = pm.getApplicationLabel(appInfo).toString().lowercase()
            label == normalized || label.contains(normalized)
        }
        if (match != null) {
            val launch = pm.getLeanbackLaunchIntentForPackage(match.packageName)
                ?: pm.getLaunchIntentForPackage(match.packageName)
            if (launch != null) {
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(launch)
                return true
            }
        }

        // Special fallback for YouTube URL if app isn't directly launchable
        if (normalized.contains("youtube")) {
            return try {
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse("https://www.youtube.com/tv")).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(intent)
                true
            } catch (_: Exception) {
                false
            }
        }

        return false
    }

    private fun extractSeconds(text: String): Int? {
        val m = Regex("""(\d{1,3})\s*(?:s|sec|secs|second|seconds)?\b""").find(text)
        return m?.groupValues?.get(1)?.toIntOrNull()
    }

    private fun result(ok: Boolean, message: String, action: String): JSONObject {
        return JSONObject().apply {
            put("ok", ok)
            put("action", action)
            put("message", message)
            put("offline", true)
        }
    }
}
