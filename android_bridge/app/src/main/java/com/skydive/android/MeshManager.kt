package com.skydive.android

import android.content.Context
import android.content.SharedPreferences
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.provider.Settings
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

/**
 * Skydive Mesh (Phase 2) for Android:
 *  - mDNS registration & discovery for `_skydive._tcp.` via `NsdManager`.
 *  - One-time 6-digit PIN pairing with tokens stored in EncryptedSharedPreferences / Keystore.
 *  - SHA-256 clipboard deduplication to avoid echo loops.
 */
class MeshManager(private val context: Context, private val port: Int) {

    private val prefs: SharedPreferences = createSecurePrefs(context)
    private val nsdManager: NsdManager = context.getSystemService(Context.NSD_SERVICE) as NsdManager
    private val rng = SecureRandom()

    val deviceId: String
    val deviceName: String = "${Build.MANUFACTURER} ${Build.MODEL}".trim()

    @Volatile
    var pairingPin: String = generatePin()
        private set

    @Volatile
    var clipboardSyncEnabled: Boolean
        get() = prefs.getBoolean(KEY_CLIPBOARD_ENABLED, true)
        set(value) {
            prefs.edit().putBoolean(KEY_CLIPBOARD_ENABLED, value).apply()
        }

    val discoveredPeers = ConcurrentHashMap<String, JSONObject>()

    private var registrationListener: NsdManager.RegistrationListener? = null
    private var discoveryListener: NsdManager.DiscoveryListener? = null
    private var lastClipHash: String = ""

    companion object {
        const val SERVICE_TYPE = "_skydive._tcp."
        private const val PREFS_NAME = "skydive_mesh_secure_prefs"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_TRUSTED_PEERS = "trusted_peers_json"
        private const val KEY_CLIPBOARD_ENABLED = "clipboard_sync_enabled"

        fun sha256(text: String): String {
            val md = MessageDigest.getInstance("SHA-256")
            return md.digest(text.toByteArray(Charsets.UTF_8))
                .joinToString("") { "%02x".format(it) }
        }
    }

    init {
        val existing = prefs.getString(KEY_DEVICE_ID, null)
        deviceId = if (!existing.isNullOrBlank()) {
            existing
        } else {
            val created = "android_${UUID.randomUUID().toString().take(10)}"
            prefs.edit().putString(KEY_DEVICE_ID, created).apply()
            created
        }
    }

    private fun createSecurePrefs(ctx: Context): SharedPreferences {
        return try {
            val masterKey = MasterKey.Builder(ctx)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            EncryptedSharedPreferences.create(
                ctx,
                PREFS_NAME,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
            )
        } catch (_: Exception) {
            // Safe fallback only if Keystore is unavailable on an older test emulator.
            ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        }
    }

    fun generatePin(): String = "%06d".format(rng.nextInt(900_000) + 100_000)

    fun rotatePin(): String {
        pairingPin = generatePin()
        return pairingPin
    }

    fun handlePairRequest(req: JSONObject): JSONObject {
        val suppliedPin = req.optString("pin", "").trim()
        val peerId = req.optString("device_id", "").trim()
        val peerName = req.optString("device_name", peerId).take(64)

        if (peerId.isEmpty() || suppliedPin.length != 6 || suppliedPin != pairingPin) {
            return JSONObject().apply {
                put("type", "pair_accept")
                put("ok", false)
                put("error", "Invalid 6-digit PIN")
            }
        }

        val tokenBytes = ByteArray(24)
        rng.nextBytes(tokenBytes)
        val token = tokenBytes.joinToString("") { "%02x".format(it) }

        val peers = loadTrustedPeers()
        peers.put(
            peerId,
            JSONObject().apply {
                put("device_name", peerName)
                put("token_hash", sha256(token))
                put("paired_at", System.currentTimeMillis())
            }
        )
        saveTrustedPeers(peers)
        rotatePin()

        return JSONObject().apply {
            put("type", "pair_accept")
            put("ok", true)
            put("token", token)
            put("device_id", deviceId)
            put("device_name", deviceName)
        }
    }

    fun verifyToken(token: String?): Boolean {
        if (token.isNullOrBlank() || token.length < 16) return false
        val digest = sha256(token.trim())
        val peers = loadTrustedPeers()
        val keys = peers.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val stored = peers.optJSONObject(k)?.optString("token_hash", "") ?: ""
            if (stored.isNotEmpty() && stored == digest) {
                return true
            }
        }
        return false
    }

    fun trustedCount(): Int = loadTrustedPeers().length()

    fun shouldSyncLocalClipboard(text: String): Boolean {
        if (!clipboardSyncEnabled || text.isBlank() || text.length > 64_000) return false
        val digest = sha256(text)
        if (digest == lastClipHash) return false
        lastClipHash = digest
        return true
    }

    fun acceptRemoteClipboard(origin: String, text: String): Boolean {
        if (!clipboardSyncEnabled || text.isBlank() || origin == deviceId) return false
        val digest = sha256(text)
        if (digest == lastClipHash) return false
        lastClipHash = digest
        return true
    }

    fun getStatusJson(): JSONObject {
        val peersArr = JSONArray()
        discoveredPeers.values.forEach { peersArr.put(it) }
        return JSONObject().apply {
            put("device_id", deviceId)
            put("device_name", deviceName)
            put("pin", pairingPin)
            put("trusted_count", trustedCount())
            put("clipboard_enabled", clipboardSyncEnabled)
            put("discovered_peers", peersArr)
        }
    }

    private fun loadTrustedPeers(): JSONObject {
        return try {
            val raw = prefs.getString(KEY_TRUSTED_PEERS, null) ?: "{}"
            JSONObject(raw)
        } catch (_: Exception) {
            JSONObject()
        }
    }

    private fun saveTrustedPeers(peers: JSONObject) {
        prefs.edit().putString(KEY_TRUSTED_PEERS, peers.toString()).apply()
    }

    fun startMdns() {
        registerService()
        startDiscovery()
    }

    fun stopMdns() {
        registrationListener?.let {
            try {
                nsdManager.unregisterService(it)
            } catch (_: Exception) {
                // Ignore.
            }
        }
        registrationListener = null

        discoveryListener?.let {
            try {
                nsdManager.stopServiceDiscovery(it)
            } catch (_: Exception) {
                // Ignore.
            }
        }
        discoveryListener = null
    }

    private fun registerService() {
        val info = NsdServiceInfo().apply {
            val suffix = Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
                ?.take(4) ?: "node"
            serviceName = "Skydive-$suffix"
            serviceType = SERVICE_TYPE
            setPort(this@MeshManager.port)
        }

        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(serviceInfo: NsdServiceInfo) {}
            override fun onRegistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
            override fun onServiceUnregistered(serviceInfo: NsdServiceInfo) {}
            override fun onUnregistrationFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
        }
        registrationListener = listener
        try {
            nsdManager.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Exception) {
            // Ignore registration errors on restricted networks.
        }
    }

    private fun startDiscovery() {
        val listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(regType: String) {}
            override fun onServiceFound(service: NsdServiceInfo) {
                if (service.serviceType.contains("_skydive._tcp")) {
                    try {
                        @Suppress("DEPRECATION")
                        nsdManager.resolveService(
                            service,
                            object : NsdManager.ResolveListener {
                                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) {}
                                override fun onServiceResolved(serviceInfo: NsdServiceInfo) {
                                    @Suppress("DEPRECATION")
                                    val host = serviceInfo.host?.hostAddress.orEmpty()
                                    if (host.isNotEmpty()) {
                                        discoveredPeers[serviceInfo.serviceName] = JSONObject().apply {
                                            put("name", serviceInfo.serviceName)
                                            put("host", host)
                                            put("port", serviceInfo.port)
                                        }
                                    }
                                }
                            }
                        )
                    } catch (_: Exception) {
                        // Ignore concurrent resolve collisions.
                    }
                }
            }

            override fun onServiceLost(service: NsdServiceInfo) {
                discoveredPeers.remove(service.serviceName)
            }

            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
        }
        discoveryListener = listener
        try {
            nsdManager.discoverServices(SERVICE_TYPE, NsdManager.PROTOCOL_DNS_SD, listener)
        } catch (_: Exception) {
            // Ignore discovery errors.
        }
    }
}
