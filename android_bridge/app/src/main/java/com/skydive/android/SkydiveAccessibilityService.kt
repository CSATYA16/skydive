package com.skydive.android

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.graphics.Path
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONArray
import org.json.JSONObject

/**
 * Accessibility bridge providing active window inspection and UI actions
 * (`click_text`, `scroll`, `home`, `back`, `open_app`) for Skydive on Android.
 */
class SkydiveAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: SkydiveAccessibilityService? = null
            private set

        fun isConnected(): Boolean = instance != null
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        // Active tree is queried on demand to preserve battery.
    }

    override fun onInterrupt() {
        // No-op.
    }

    override fun onDestroy() {
        if (instance === this) {
            instance = null
        }
        super.onDestroy()
    }

    fun getScreenSnapshot(): JSONObject {
        val root = rootInActiveWindow
        val nodes = JSONArray()
        val activePackage = root?.packageName?.toString().orEmpty()
        if (root != null) {
            collectTextNodes(root, nodes, limit = 120)
        }
        return JSONObject().apply {
            put("active_package", activePackage)
            put("node_count", nodes.length())
            put("nodes", nodes)
        }
    }

    private fun collectTextNodes(node: AccessibilityNodeInfo, out: JSONArray, limit: Int) {
        if (out.length() >= limit) return
        val label = sequenceOf(node.text, node.contentDescription)
            .mapNotNull { it?.toString()?.trim() }
            .firstOrNull { it.isNotEmpty() }

        if (!label.isNullOrEmpty()) {
            out.put(
                JSONObject().apply {
                    put("text", label.take(80))
                    put("clickable", node.isClickable)
                    put("class", node.className?.toString().orEmpty())
                }
            )
        }

        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            collectTextNodes(child, out, limit)
            child.recycle()
        }
    }

    fun clickText(target: String): Boolean {
        val needle = target.trim().lowercase()
        if (needle.isEmpty()) return false
        val root = rootInActiveWindow ?: return false
        return findAndClickNode(root, needle)
    }

    private fun findAndClickNode(node: AccessibilityNodeInfo, needle: String): Boolean {
        val text = node.text?.toString()?.trim()?.lowercase().orEmpty()
        val desc = node.contentDescription?.toString()?.trim()?.lowercase().orEmpty()
        if ((text.isNotEmpty() && text.contains(needle)) || (desc.isNotEmpty() && desc.contains(needle))) {
            var current: AccessibilityNodeInfo? = node
            while (current != null) {
                if (current.isClickable) {
                    return current.performAction(AccessibilityNodeInfo.ACTION_CLICK)
                }
                current = current.parent
            }
        }

        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            val clicked = findAndClickNode(child, needle)
            child.recycle()
            if (clicked) return true
        }
        return false
    }

    fun performScroll(direction: String = "down"): Boolean {
        val metrics = resources.displayMetrics
        val cx = metrics.widthPixels * 0.5f
        val startY: Float
        val endY: Float
        when (direction.lowercase()) {
            "up" -> {
                startY = metrics.heightPixels * 0.30f
                endY = metrics.heightPixels * 0.75f
            }
            else -> {
                startY = metrics.heightPixels * 0.75f
                endY = metrics.heightPixels * 0.30f
            }
        }

        val path = Path().apply {
            moveTo(cx, startY)
            lineTo(cx, endY)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0, 260)
        val gesture = GestureDescription.Builder().addStroke(stroke).build()
        return dispatchGesture(gesture, null, null)
    }

    fun goHome(): Boolean = performGlobalAction(GLOBAL_ACTION_HOME)

    fun goBack(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)

    fun openApp(appNameOrPackage: String): JSONObject =
        LocalRouter.handleOpenApp(this, appNameOrPackage)
}
