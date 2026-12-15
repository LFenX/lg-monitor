package ink.lfen.lgmon

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import org.json.JSONObject
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * In-app APK updater: downloads official lgmon-android-<version>.apk from GitHub Releases,
 * reuses verified cached APKs to avoid redundant downloads, handles Android 8+ install-unknown-apps
 * permission and background-launch safety with automatic resume on return, enforces strict SHA-256
 * verification against SHA256SUMS, and launches Android's package installer.
 */
object ApkUpdater {
    private data class PendingInstall(
        val file: File,
        val expectedSha256: String,
        val version: String,
    )

    private val inFlight = AtomicBoolean(false)
    private val stateJson = AtomicReference("""{"state":"idle"}""")
    private val pendingInstall = AtomicReference<PendingInstall?>(null)

    fun currentStateJson(): String = stateJson.get()

    internal fun isAllowedDownloadUrl(rawUrl: String): Boolean {
        val trimmed = rawUrl.trim()
        if (!trimmed.startsWith("https://")) return false
        return runCatching {
            val u = URL(trimmed)
            val host = u.host.lowercase()
            val allowedHost = host == "github.com" ||
                host.endsWith(".githubusercontent.com") ||
                host == "release-assets.githubusercontent.com"
            allowedHost && u.path.lowercase().endsWith(".apk")
        }.getOrDefault(false)
    }

    internal fun isValidSha256(raw: String): Boolean =
        raw.trim().matches(Regex("^[0-9a-fA-F]{64}$"))

    internal fun sha256File(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(32 * 1024)
            while (true) {
                val n = input.read(buf)
                if (n < 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    internal fun hasVerifiedCachedApk(targetFile: File, expectedSha256: String): Boolean {
        if (!targetFile.isFile || targetFile.length() <= 0L) return false
        if (!isValidSha256(expectedSha256)) return false
        return runCatching {
            sha256File(targetFile).equals(expectedSha256.trim(), ignoreCase = true)
        }.getOrDefault(false)
    }

    fun startUpdate(
        context: Context,
        downloadUrl: String,
        expectedSha256: String,
        version: String,
        isForeground: () -> Boolean = { true },
        emit: (String) -> Unit,
    ): Boolean {
        if (!inFlight.compareAndSet(false, true)) return false
        val appCtx = context.applicationContext
        Thread({
            try {
                if (!isAllowedDownloadUrl(downloadUrl)) {
                    throw IllegalArgumentException("安装包来源不受信任，仅支持官方 GitHub Releases 下载")
                }
                val expectedClean = expectedSha256.trim().lowercase()
                if (!isValidSha256(expectedClean)) {
                    throw IllegalArgumentException("缺少有效的 SHA-256 校验值，已中止安装")
                }

                val dir = File(appCtx.cacheDir, "updates").apply { mkdirs() }
                val safeVer = version.replace(Regex("[^0-9A-Za-z._-]"), "").ifEmpty { "latest" }
                val partFile = File(dir, "lgmon-android-$safeVer.apk.part")
                val targetFile = File(dir, "lgmon-android-$safeVer.apk")

                // Reuse already-downloaded APK if its SHA-256 still matches (e.g. returning after granting install permission).
                val cacheHit = hasVerifiedCachedApk(targetFile, expectedClean)
                dir.listFiles()?.forEach { old ->
                    if (!old.isFile) return@forEach
                    if (cacheHit && old.absolutePath == targetFile.absolutePath) return@forEach
                    if (old.name.endsWith(".apk") || old.name.endsWith(".part")) {
                        old.delete()
                    }
                }

                if (cacheHit) {
                    publish("verifying", version, targetFile.length(), targetFile.length(), "", emit)
                } else {
                    publish("downloading", version, 0L, 0L, "", emit)
                    val digest = MessageDigest.getInstance("SHA-256")
                    val conn = openFollowingRedirects(downloadUrl)
                    try {
                        val total = conn.contentLengthLong.coerceAtLeast(0L)
                        var done = 0L
                        var lastEmit = 0L
                        conn.inputStream.use { input ->
                            FileOutputStream(partFile).use { output ->
                                val buf = ByteArray(32 * 1024)
                                while (true) {
                                    val n = input.read(buf)
                                    if (n < 0) break
                                    output.write(buf, 0, n)
                                    digest.update(buf, 0, n)
                                    done += n
                                    val now = System.currentTimeMillis()
                                    if (now - lastEmit >= 180) {
                                        lastEmit = now
                                        publish("downloading", version, done, total, "", emit)
                                    }
                                }
                                output.flush()
                            }
                        }
                        publish("verifying", version, done, total, "", emit)
                    } finally {
                        conn.disconnect()
                    }

                    val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                    if (!actualSha.equals(expectedClean, ignoreCase = true)) {
                        partFile.delete()
                        throw SecurityException("APK SHA-256 校验不匹配，已删除损坏文件")
                    }

                    if (!partFile.renameTo(targetFile)) {
                        partFile.copyTo(targetFile, overwrite = true)
                        partFile.delete()
                    }
                }

                launchOrQueueInstall(appCtx, targetFile, expectedClean, version, isForeground(), emit)
            } catch (e: Throwable) {
                pendingInstall.set(null)
                publish("error", version, 0L, 0L, e.message ?: "更新失败，请稍后重试", emit)
            } finally {
                inFlight.set(false)
            }
        }, "lgmon-apk-updater").apply { isDaemon = true }.start()
        return true
    }

    /**
     * Called from MainActivity.onResume(): automatically launches the package installer when the
     * user returns from granting "Install unknown apps" permission or brings the app back to foreground
     * after a background download completed.
     */
    fun resumePendingInstall(context: Context, emit: (String) -> Unit): Boolean {
        val pending = pendingInstall.get() ?: return false
        val appCtx = context.applicationContext
        if (!pending.file.isFile) {
            pendingInstall.compareAndSet(pending, null)
            return false
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !appCtx.packageManager.canRequestPackageInstalls()) {
            return false
        }
        if (!pendingInstall.compareAndSet(pending, null)) return false
        if (!inFlight.compareAndSet(false, true)) {
            pendingInstall.compareAndSet(null, pending)
            return false
        }
        Thread({
            try {
                publish("verifying", pending.version, pending.file.length(), pending.file.length(), "", emit)
                if (!hasVerifiedCachedApk(pending.file, pending.expectedSha256)) {
                    pending.file.delete()
                    throw SecurityException("缓存安装包校验失效，请重新下载更新")
                }
                launchPackageInstaller(appCtx, pending.file, pending.version, emit)
            } catch (e: Throwable) {
                publish("error", pending.version, 0L, 0L, e.message ?: "拉起安装器失败，请重试", emit)
            } finally {
                inFlight.set(false)
            }
        }, "lgmon-apk-resume").apply { isDaemon = true }.start()
        return true
    }

    private fun launchOrQueueInstall(
        appCtx: Context,
        targetFile: File,
        expectedSha256: String,
        version: String,
        foreground: Boolean,
        emit: (String) -> Unit,
    ) {
        val size = targetFile.length()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !appCtx.packageManager.canRequestPackageInstalls()) {
            pendingInstall.set(PendingInstall(targetFile, expectedSha256, version))
            publish(
                "permission_required",
                version,
                size,
                size,
                "请在系统设置中允许 lgmon 安装未知应用，开启后返回将自动继续安装",
                emit,
            )
            if (foreground) {
                val permIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${appCtx.packageName}"),
                ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                appCtx.startActivity(permIntent)
            }
            return
        }

        if (!foreground) {
            pendingInstall.set(PendingInstall(targetFile, expectedSha256, version))
            publish(
                "ready",
                version,
                size,
                size,
                "安装包已下载并校验完成，回到 lgmon 将自动继续安装",
                emit,
            )
            return
        }

        pendingInstall.set(null)
        launchPackageInstaller(appCtx, targetFile, version, emit)
    }

    private fun launchPackageInstaller(
        appCtx: Context,
        targetFile: File,
        version: String,
        emit: (String) -> Unit,
    ) {
        publish("installing", version, targetFile.length(), targetFile.length(), "", emit)
        val uri = FileProvider.getUriForFile(appCtx, "${appCtx.packageName}.fileprovider", targetFile)
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        appCtx.startActivity(installIntent)
    }

    private fun openFollowingRedirects(startUrl: String): HttpURLConnection {
        var current = startUrl
        repeat(6) {
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 15_000
                readTimeout = 30_000
                setRequestProperty("User-Agent", "lgmon-android-updater")
            }
            val code = conn.responseCode
            if (code in 300..399) {
                val loc = conn.getHeaderField("Location").orEmpty()
                conn.disconnect()
                if (loc.isBlank()) throw IllegalStateException("下载跳转缺少目标地址")
                current = URL(URL(current), loc).toString()
                if (!current.startsWith("https://")) {
                    throw SecurityException("拒绝不安全的非 HTTPS 跳转")
                }
            } else if (code in 200..299) {
                return conn
            } else {
                conn.disconnect()
                throw IllegalStateException("下载安装包失败（HTTP $code）")
            }
        }
        throw IllegalStateException("下载跳转次数过多")
    }

    private fun publish(
        state: String,
        version: String,
        done: Long,
        total: Long,
        message: String,
        emit: (String) -> Unit,
    ) {
        val json = JSONObject().apply {
            put("state", state)
            if (version.isNotEmpty()) put("version", version)
            if (done > 0) put("done", done)
            if (total > 0) put("total", total)
            if (message.isNotEmpty()) put("message", message)
        }.toString()
        stateJson.set(json)
        emit(json)
    }
}
