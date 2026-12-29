package com.skydive.tv

import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import android.view.KeyEvent
import org.json.JSONObject

/**
 * Zero-latency offline intent matcher for common Android TV / Google TV commands.
 * Runs fully locally without cloud calls or mobile data.
 */
object LocalTvRouter {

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

        // Navigation
        if (text == "home" || text == "go home" || text.contains("home screen")) {
            val ok = TvAccessibilityService.instance?.home() ?: false
            return result(ok, if (ok) "Going home." else "Enable Accessibility to go home.", "home")
        }
        if (text == "back" || text == "go back") {
            val ok = TvAccessibilityService.instance?.back() ?: false
            return result(ok, if (ok) "Going back." else "Enable Accessibility to go back.", "back")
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
            return result(true, "Unmuted.", "mute")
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
            val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
            val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)

            if (text.contains("up") || text.contains("louder") || text == "vol+") {
                audio.adjustStreamVolume(
                    AudioManager.STREAM_MUSIC,
                    AudioManager.ADJUST_RAISE,
                    AudioManager.FLAG_SHOW_UI
                )
                return result(true, "Volume up.", "volume_up")
            }
            if (text.contains("down") || text.contains("quieter") || text == "vol-") {
                audio.adjustStreamVolume(
                    AudioManager.STREAM_MUSIC,
                    AudioManager.ADJUST_LOWER,
                    AudioManager.FLAG_SHOW_UI
                )
                return result(true, "Volume down.", "volume_down")
            }
            if (pctMatch != null) {
                val pct = pctMatch.groupValues[1].toInt().coerceIn(0, 100)
                val target = ((pct / 100.0) * max).toInt().coerceIn(0, max)
                audio.setStreamVolume(AudioManager.STREAM_MUSIC, target, AudioManager.FLAG_SHOW_UI)
                return result(true, "Volume set to $pct%.", "volume")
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

        return null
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

    fun toggleMute(context: Context): Boolean {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val nextMute = !audio.isStreamMute(AudioManager.STREAM_MUSIC)
        setMuted(context, nextMute)
        return nextMute
    }

    private fun setMuted(context: Context, mute: Boolean) {
        val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audio.adjustStreamVolume(
            AudioManager.STREAM_MUSIC,
            if (mute) AudioManager.ADJUST_MUTE else AudioManager.ADJUST_UNMUTE,
            AudioManager.FLAG_SHOW_UI
        )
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
