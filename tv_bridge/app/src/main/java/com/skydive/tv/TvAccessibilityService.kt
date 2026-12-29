package com.skydive.tv

import android.accessibilityservice.AccessibilityService
import android.media.AudioManager
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

/**
 * Accessibility service for Android TV / Google TV.
 * Reads active TV app / media context and executes D-pad, navigation,
 * media playback, volume, and app launch actions.
 */
class TvAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: TvAccessibilityService? = null
            private set

        fun isConnected(): Boolean = instance != null
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // On-demand context inspection via getMediaContext().
    }

    override fun onInterrupt() {
        // No continuous speech stream owned here.
    }

    override fun onDestroy() {
        if (instance === this) instance = null
        super.onDestroy()
    }

    fun getMediaContext(maxNodes: Int = 60): JSONObject {
        val root = rootInActiveWindow
        val labels = JSONArray()
        val activePkg = root?.packageName?.toString().orEmpty()

        if (root != null) {
            collectLabels(root, labels, maxNodes)
        }

        val audio = getSystemService(AUDIO_SERVICE) as AudioManager
        val volume = audio.getStreamVolume(AudioManager.STREAM_MUSIC)
        val maxVolume = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC).coerceAtLeast(1)

        return JSONObject().apply {
            put("active_package", activePkg)
            put("volume_percent", (volume * 100) / maxVolume)
            put("muted", audio.isStreamMute(AudioManager.STREAM_MUSIC))
            put("visible_labels", labels)
        }
    }

    private fun collectLabels(node: AccessibilityNodeInfo?, out: JSONArray, limit: Int) {
        if (node == null || out.length() >= limit) return
        val text = node.text?.toString()?.trim()
            ?: node.contentDescription?.toString()?.trim()
            ?: ""
        if (text.isNotEmpty() && text.length <= 100) {
            out.put(text)
        }
        for (i in 0 until node.childCount) {
            if (out.length() >= limit) break
            collectLabels(node.getChild(i), out, limit)
        }
    }

    fun home(): Boolean = performGlobalAction(GLOBAL_ACTION_HOME)

    fun back(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)

    fun playPause(): Boolean {
        LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, 1)
        return true
    }

    fun skipForward(steps: Int = 3): Boolean {
        LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, steps)
        return true
    }

    fun skipBack(steps: Int = 1): Boolean {
        LocalTvRouter.dispatchMediaKey(this, KeyEvent.KEYCODE_MEDIA_REWIND, steps)
        return true
    }

    fun volumeUp(): Boolean {
        LocalTvRouter.adjustVolume(this, AudioManager.ADJUST_RAISE)
        return true
    }

    fun volumeDown(): Boolean {
        LocalTvRouter.adjustVolume(this, AudioManager.ADJUST_LOWER)
        return true
    }

    fun mute(): Boolean {
        LocalTvRouter.toggleMute(this)
        return true
    }

    fun openApp(name: String): Boolean = LocalTvRouter.openApp(this, name)
}
