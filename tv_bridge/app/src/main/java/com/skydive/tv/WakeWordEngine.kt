package com.skydive.tv

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import java.util.Locale

/**
 * Lightweight, low-CPU wake word & voice command loop for Android TV / Google TV.
 * Uses Android's SpeechRecognizer on the main thread with adaptive restart backoff
 * on ERROR_NO_MATCH / ERROR_SPEECH_TIMEOUT, a subtle ToneGenerator confirmation chime,
 * and automatic pause/resume around command capture and TTS playback.
 */
class WakeWordEngine(
    private val context: Context,
    private val onStateChange: (state: String, detail: String) -> Unit,
    private val onPartialTranscript: (text: String) -> Unit,
    private val onCommandCaptured: (command: String) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    private var toneGenerator: ToneGenerator? = null

    @Volatile
    private var wakeEnabled: Boolean = false

    @Volatile
    private var isPausedForSpeech: Boolean = false

    @Volatile
    private var isCapturingCommand: Boolean = false

    @Volatile
    private var isListeningActive: Boolean = false

    @Volatile
    private var isDestroyed: Boolean = false

    private var consecutiveErrors: Int = 0
    private var pendingRestartRunnable: Runnable? = null
    private var wakeWordAlreadyTriggeredInUtterance: Boolean = false

    companion object {
        private val WAKE_VARIANTS = listOf(
            "hey skydive",
            "hey sky dive",
            "hey sky-dive",
            "hey skidive",
            "hey skydye",
            "ok skydive",
            "skydive",
            "sky dive",
            "sky-dive",
            "skidive",
            "skydye"
        )

        private const val RESTART_DELAY_NORMAL_MS = 450L
        private const val RESTART_DELAY_MAX_MS = 2800L
        private const val COMMAND_WINDOW_DELAY_MS = 280L
    }

    fun isWakeEnabled(): Boolean = wakeEnabled

    fun isCapturingCommandNow(): Boolean = isCapturingCommand

    fun hasRecordAudioPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun setWakeEnabled(enabled: Boolean): Boolean {
        wakeEnabled = enabled
        if (enabled) {
            if (!hasRecordAudioPermission()) {
                wakeEnabled = false
                onStateChange("ERROR", "Microphone permission required for Wake Word.")
                return false
            }
            if (!SpeechRecognizer.isRecognitionAvailable(context)) {
                wakeEnabled = false
                onStateChange("ERROR", "Speech service unavailable on this TV.")
                return false
            }
            isDestroyed = false
            isPausedForSpeech = false
            isCapturingCommand = false
            consecutiveErrors = 0
            onStateChange("WAKE_WORD", "Wake Word Ready")
            scheduleStart(180L)
        } else {
            mainHandler.post {
                cancelPendingRestart()
                if (!isCapturingCommand) {
                    stopRecognizerQuietly()
                    onStateChange("IDLE", "Ready")
                }
            }
        }
        return wakeEnabled
    }

    /**
     * Triggers one-shot command listening immediately (e.g. from the "Ask Skydive" button),
     * pausing wake-word monitoring without microphone contention.
     */
    fun startManualCommandCapture(): Boolean {
        if (!hasRecordAudioPermission()) {
            onStateChange("ERROR", "Microphone permission required.")
            return false
        }
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            onStateChange("ERROR", "Speech service unavailable on this TV.")
            return false
        }
        mainHandler.post {
            cancelPendingRestart()
            stopRecognizerQuietly()
            isPausedForSpeech = false
            isCapturingCommand = true
            wakeWordAlreadyTriggeredInUtterance = false
            playChime()
            onStateChange("LISTENING", "Listening...")
            startRecognizerInternal(forCommand = true)
        }
        return true
    }

    fun cancelActiveCapture() {
        mainHandler.post {
            cancelPendingRestart()
            isCapturingCommand = false
            isPausedForSpeech = false
            stopRecognizerQuietly()
            if (wakeEnabled) {
                onStateChange("WAKE_WORD", "Wake Word Ready")
                scheduleStart(RESTART_DELAY_NORMAL_MS)
            } else {
                onStateChange("IDLE", "Ready")
            }
        }
    }

    /**
     * Called when Skydive begins speaking via TTS so the TV speakers never re-trigger the mic.
     */
    fun pauseForSpeaking() {
        mainHandler.post {
            isPausedForSpeech = true
            cancelPendingRestart()
            if (!isCapturingCommand) {
                stopRecognizerQuietly()
            }
        }
    }

    /**
     * Called after TTS finishes (or after a safety timeout) to resume wake-word listening.
     */
    fun resumeAfterSpeaking(delayMs: Long = 550L) {
        mainHandler.post {
            isPausedForSpeech = false
            isCapturingCommand = false
            if (wakeEnabled && !isDestroyed) {
                onStateChange("WAKE_WORD", "Wake Word Ready")
                scheduleStart(delayMs)
            } else if (!isDestroyed) {
                onStateChange("IDLE", "Ready")
            }
        }
    }

    fun destroy() {
        isDestroyed = true
        wakeEnabled = false
        isPausedForSpeech = false
        isCapturingCommand = false
        mainHandler.post {
            cancelPendingRestart()
            stopRecognizerQuietly()
            try {
                recognizer?.destroy()
            } catch (_: Exception) {
                // Ignore.
            }
            recognizer = null
            try {
                toneGenerator?.release()
            } catch (_: Exception) {
                // Ignore.
            }
            toneGenerator = null
        }
    }

    private fun ensureRecognizer(): SpeechRecognizer? {
        if (recognizer != null) return recognizer
        return try {
            SpeechRecognizer.createSpeechRecognizer(context).also { sr ->
                sr.setRecognitionListener(listener)
                recognizer = sr
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun cancelPendingRestart() {
        pendingRestartRunnable?.let { mainHandler.removeCallbacks(it) }
        pendingRestartRunnable = null
    }

    private fun scheduleStart(delayMs: Long) {
        if (isDestroyed || isPausedForSpeech) return
        if (!wakeEnabled && !isCapturingCommand) return
        cancelPendingRestart()
        val runnable = Runnable {
            pendingRestartRunnable = null
            if (!isDestroyed && !isPausedForSpeech && (wakeEnabled || isCapturingCommand)) {
                startRecognizerInternal(forCommand = isCapturingCommand)
            }
        }
        pendingRestartRunnable = runnable
        mainHandler.postDelayed(runnable, delayMs)
    }

    private fun stopRecognizerQuietly() {
        isListeningActive = false
        try {
            recognizer?.stopListening()
            recognizer?.cancel()
        } catch (_: Exception) {
            // Ignore.
        }
    }

    private fun startRecognizerInternal(forCommand: Boolean) {
        if (isDestroyed || !hasRecordAudioPermission()) return
        val sr = ensureRecognizer() ?: run {
            onStateChange("ERROR", "SpeechRecognizer unavailable.")
            return
        }
        wakeWordAlreadyTriggeredInUtterance = false
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(
                RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                RecognizerIntent.LANGUAGE_MODEL_FREE_FORM
            )
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, Locale.getDefault().toLanguageTag())
            if (!forCommand) {
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS, 1500L)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 900L)
            }
        }
        try {
            isListeningActive = true
            sr.startListening(intent)
        } catch (_: Exception) {
            isListeningActive = false
            consecutiveErrors++
            val backoff = computeBackoffMs()
            if (wakeEnabled && !isPausedForSpeech) {
                scheduleStart(backoff)
            }
        }
    }

    private fun computeBackoffMs(): Long {
        val step = consecutiveErrors.coerceIn(0, 5)
        return (RESTART_DELAY_NORMAL_MS + step * 420L).coerceAtMost(RESTART_DELAY_MAX_MS)
    }

    private fun playChime() {
        try {
            if (toneGenerator == null) {
                toneGenerator = ToneGenerator(AudioManager.STREAM_NOTIFICATION, 75)
            }
            toneGenerator?.startTone(ToneGenerator.TONE_PROP_BEEP, 130)
        } catch (_: Exception) {
            // Some TV firmware blocks ToneGenerator — never crash on a chime.
        }
    }

    /**
     * Checks whether a transcript contains a wake phrase.
     * Returns null if not matched, "" if only the wake phrase was spoken,
     * or the trailing command string (e.g. "mute" from "hey skydive mute").
     */
    private fun extractTrailingCommand(raw: String): String? {
        val lower = raw.trim().lowercase()
        if (lower.isEmpty()) return null
        for (variant in WAKE_VARIANTS) {
            val idx = lower.indexOf(variant)
            if (idx >= 0) {
                val after = lower.substring(idx + variant.length)
                    .trim(' ', ',', '.', '!', '?', ':', ';')
                return after
            }
        }
        return null
    }

    private fun handleWakeHit(trailingCommand: String) {
        if (wakeWordAlreadyTriggeredInUtterance) return
        wakeWordAlreadyTriggeredInUtterance = true
        consecutiveErrors = 0
        cancelPendingRestart()
        stopRecognizerQuietly()
        playChime()

        if (trailingCommand.isNotBlank()) {
            isCapturingCommand = false
            onPartialTranscript(trailingCommand)
            onStateChange("THINKING", "Thinking...")
            onCommandCaptured(trailingCommand)
        } else {
            isCapturingCommand = true
            onStateChange("LISTENING", "Listening...")
            scheduleStart(COMMAND_WINDOW_DELAY_MS)
        }
    }

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {
            isListeningActive = true
            consecutiveErrors = 0
            if (isCapturingCommand) {
                onStateChange("LISTENING", "Listening...")
            } else if (wakeEnabled && !isPausedForSpeech) {
                onStateChange("WAKE_WORD", "Wake Word Ready")
            }
        }

        override fun onBeginningOfSpeech() {}
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}

        override fun onEndOfSpeech() {
            isListeningActive = false
            if (isCapturingCommand) {
                onStateChange("THINKING", "Thinking...")
            }
        }

        override fun onError(error: Int) {
            isListeningActive = false
            if (isDestroyed || isPausedForSpeech) return

            if (isCapturingCommand) {
                isCapturingCommand = false
                val msg = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH,
                    SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Didn't catch a command."
                    SpeechRecognizer.ERROR_AUDIO -> "Mic audio error."
                    else -> "Voice error ($error)."
                }
                if (wakeEnabled) {
                    onStateChange("WAKE_WORD", msg)
                    scheduleStart(RESTART_DELAY_NORMAL_MS + 250L)
                } else {
                    onStateChange("ERROR", msg)
                }
                return
            }

            // Wake-word mode: quietly restart with adaptive backoff on normal silence timeouts.
            if (wakeEnabled) {
                if (error == SpeechRecognizer.ERROR_NO_MATCH ||
                    error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                ) {
                    consecutiveErrors = 0
                    scheduleStart(RESTART_DELAY_NORMAL_MS)
                } else if (error == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                    wakeEnabled = false
                    onStateChange("ERROR", "Microphone permission denied.")
                } else {
                    consecutiveErrors++
                    // Recreate recognizer if it gets wedged (busy/client error).
                    if (error == SpeechRecognizer.ERROR_CLIENT ||
                        error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                    ) {
                        try {
                            recognizer?.destroy()
                        } catch (_: Exception) {
                            // Ignore.
                        }
                        recognizer = null
                    }
                    scheduleStart(computeBackoffMs())
                }
            }
        }

        override fun onPartialResults(partialResults: Bundle?) {
            if (isDestroyed || isPausedForSpeech) return
            val matches = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?: return
            val top = matches.firstOrNull()?.trim().orEmpty()
            if (top.isEmpty()) return

            if (isCapturingCommand) {
                onPartialTranscript(top)
                return
            }

            if (wakeEnabled) {
                for (candidate in matches) {
                    val trailing = extractTrailingCommand(candidate)
                    if (trailing != null && trailing.isEmpty()) {
                        // Immediate chime + command window on standalone wake word partial hit.
                        handleWakeHit("")
                        return
                    }
                }
            }
        }

        override fun onResults(results: Bundle?) {
            isListeningActive = false
            if (isDestroyed || isPausedForSpeech) return
            val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?: emptyList()
            val top = matches.firstOrNull()?.trim().orEmpty()

            if (isCapturingCommand) {
                isCapturingCommand = false
                if (top.isNotEmpty()) {
                    onPartialTranscript(top)
                    onStateChange("THINKING", "Thinking...")
                    onCommandCaptured(top)
                } else if (wakeEnabled) {
                    onStateChange("WAKE_WORD", "Wake Word Ready")
                    scheduleStart(RESTART_DELAY_NORMAL_MS)
                } else {
                    onStateChange("IDLE", "Ready")
                }
                return
            }

            if (wakeEnabled) {
                for (candidate in matches) {
                    val trailing = extractTrailingCommand(candidate)
                    if (trailing != null) {
                        handleWakeHit(trailing)
                        return
                    }
                }
                consecutiveErrors = 0
                scheduleStart(RESTART_DELAY_NORMAL_MS)
            }
        }

        override fun onEvent(eventType: Int, params: Bundle?) {}
    }
}
