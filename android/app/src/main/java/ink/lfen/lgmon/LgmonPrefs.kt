package ink.lfen.lgmon

import android.annotation.SuppressLint
import android.content.Context
import android.provider.Settings
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.util.UUID

data class SavedHost(
    val url: String,
    val name: String,
    val lastUsedAt: Long = 0L,
)

class LgmonPrefs(private val context: Context) {
    private val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    var mode: String
        get() = prefs.getString(KEY_MODE, MODE_LOCAL) ?: MODE_LOCAL
        set(value) {
            val clean = if (value == MODE_REMOTE) MODE_REMOTE else MODE_LOCAL
            prefs.edit().putString(KEY_MODE, clean).apply()
        }

    var remoteUrl: String
        get() = prefs.getString(KEY_REMOTE_URL, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_REMOTE_URL, value.trim()).apply()
        }

    var remoteName: String
        get() = prefs.getString(KEY_REMOTE_NAME, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_REMOTE_NAME, value.trim()).apply()
        }

    var backgroundServiceEnabled: Boolean
        get() = prefs.getBoolean(KEY_BG_SERVICE, true)
        set(value) {
            prefs.edit().putBoolean(KEY_BG_SERVICE, value).apply()
        }

    var localMonitorEnabled: Boolean
        get() = prefs.getBoolean(KEY_LOCAL_MONITOR, false)
        set(value) {
            prefs.edit().putBoolean(KEY_LOCAL_MONITOR, value).apply()
        }

    var localAdminToken: String
        get() = prefs.getString(KEY_LOCAL_ADMIN_TOKEN, "") ?: ""
        set(value) {
            prefs.edit().putString(KEY_LOCAL_ADMIN_TOKEN, value.trim()).apply()
        }

    fun getSavedHosts(): List<SavedHost> {
        val raw = prefs.getString(KEY_SAVED_HOSTS, "[]") ?: "[]"
        val out = mutableListOf<SavedHost>()
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val url = obj.optString("url", "").trim()
                val name = obj.optString("name", "").trim()
                val used = obj.optLong("lastUsedAt", 0L)
                if (url.isNotEmpty()) {
                    out += SavedHost(url, name.ifEmpty { url }, used)
                }
            }
        } catch (_: Exception) {
            // Reset corrupted JSON gracefully on next save.
        }
        return out.sortedByDescending { it.lastUsedAt }
    }

    fun upsertSavedHost(url: String, name: String) {
        val cleanUrl = url.trim().trimEnd('/')
        if (cleanUrl.isEmpty()) return
        val cleanName = name.trim().ifEmpty { cleanUrl }
        val existing = getSavedHosts().filterNot { it.url.equals(cleanUrl, ignoreCase = true) }
        val updated = (listOf(SavedHost(cleanUrl, cleanName, System.currentTimeMillis())) + existing).take(12)
        saveHosts(updated)
    }

    fun removeSavedHost(url: String) {
        val cleanUrl = url.trim().trimEnd('/')
        val filtered = getSavedHosts().filterNot { it.url.equals(cleanUrl, ignoreCase = true) }
        saveHosts(filtered)
    }

    private fun saveHosts(hosts: List<SavedHost>) {
        val arr = JSONArray()
        for (h in hosts) {
            arr.put(
                JSONObject().apply {
                    put("url", h.url)
                    put("name", h.name)
                    put("lastUsedAt", h.lastUsedAt)
                }
            )
        }
        prefs.edit().putString(KEY_SAVED_HOSTS, arr.toString()).apply()
    }

    /**
     * Returns a stable 32-hex-char device machine identifier matching internal/osinfo's format so
     * Cloud Sync recognizes the same phone across upgrades and reinstalls without creating duplicates.
     */
    @SuppressLint("HardwareIds")
    fun stableMachineId(): String {
        val cached = prefs.getString(KEY_MACHINE_ID, "") ?: ""
        if (cached.matches(Regex("^[0-9a-f]{32}$"))) {
            return cached
        }
        val androidId = runCatching {
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID)
        }.getOrNull().orEmpty().trim()
        val seed = if (androidId.isNotEmpty()) {
            "lgmon-android:${context.packageName}:$androidId"
        } else {
            "lgmon-android:${context.packageName}:${UUID.randomUUID()}"
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(seed.toByteArray(Charsets.UTF_8))
        val hex = digest.take(16).joinToString("") { "%02x".format(it) }
        prefs.edit().putString(KEY_MACHINE_ID, hex).apply()
        return hex
    }

    companion object {
        const val MODE_LOCAL = "local"
        const val MODE_REMOTE = "remote"
        private const val PREFS_NAME = "lgmon_android_prefs"
        private const val KEY_MODE = "mode"
        private const val KEY_REMOTE_URL = "remote_url"
        private const val KEY_REMOTE_NAME = "remote_name"
        private const val KEY_BG_SERVICE = "bg_service"
        private const val KEY_LOCAL_MONITOR = "local_monitor"
        private const val KEY_LOCAL_ADMIN_TOKEN = "local_admin_token"
        private const val KEY_SAVED_HOSTS = "saved_hosts"
        private const val KEY_MACHINE_ID = "machine_id"
    }
}
