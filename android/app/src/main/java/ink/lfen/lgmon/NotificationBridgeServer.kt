package ink.lfen.lgmon

import android.content.Context
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Minimal loopback HTTP callback endpoint that receives structured alert JSON from Go's
 * internal/notify/toast_bridge.go and posts native Android notifications.
 */
class NotificationBridgeServer(private val context: Context) {
    private val running = AtomicBoolean(false)
    private var serverSocket: ServerSocket? = null
    private var pool: ExecutorService? = null

    val secret: String = ByteArray(24).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }

    val url: String
        get() = serverSocket?.localPort?.takeIf { it > 0 }?.let { "http://127.0.0.1:$it/notify" } ?: ""

    fun start(): String {
        if (!running.compareAndSet(false, true)) return url
        val ss = ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"))
        serverSocket = ss
        val exec = Executors.newCachedThreadPool { r ->
            Thread(r, "lgmon-notify-bridge").apply { isDaemon = true }
        }
        pool = exec
        exec.execute {
            while (running.get() && !ss.isClosed) {
                try {
                    val client = ss.accept()
                    exec.execute { handleClient(client) }
                } catch (_: Exception) {
                    if (!running.get()) break
                }
            }
        }
        return url
    }

    fun stop() {
        if (!running.compareAndSet(true, false)) return
        runCatching { serverSocket?.close() }
        serverSocket = null
        pool?.shutdownNow()
        pool = null
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            sock.soTimeout = 4000
            val input = BufferedInputStream(sock.getInputStream())
            val out = sock.getOutputStream()

            val headerBytes = readUntilHeadersEnd(input) ?: run {
                writeStatus(out, 400, "Bad Request")
                return
            }
            val headerText = String(headerBytes, Charsets.ISO_8859_1)
            val lines = headerText.split("\r\n")
            val requestLine = lines.firstOrNull().orEmpty()
            val parts = requestLine.split(' ')
            if (parts.size < 2 || parts[0] != "POST" || parts[1] != "/notify") {
                writeStatus(out, 404, "Not Found")
                return
            }

            var contentLength = 0
            var providedSecret = ""
            for (line in lines.drop(1)) {
                val colon = line.indexOf(':')
                if (colon <= 0) continue
                val key = line.substring(0, colon).trim().lowercase()
                val value = line.substring(colon + 1).trim()
                when (key) {
                    "content-length" -> contentLength = value.toIntOrNull() ?: 0
                    "x-lgmon-android-secret" -> providedSecret = value
                }
            }

            if (!MessageDigest.isEqual(providedSecret.toByteArray(Charsets.UTF_8), secret.toByteArray(Charsets.UTF_8))) {
                writeStatus(out, 401, "Unauthorized")
                return
            }
            if (contentLength <= 0 || contentLength > 64 * 1024) {
                writeStatus(out, 413, "Payload Too Large")
                return
            }

            val body = ByteArray(contentLength)
            var read = 0
            while (read < contentLength) {
                val n = input.read(body, read, contentLength - read)
                if (n <= 0) break
                read += n
            }
            if (read != contentLength) {
                writeStatus(out, 400, "Bad Request")
                return
            }

            val payload = parsePayload(String(body, Charsets.UTF_8)) ?: run {
                writeStatus(out, 400, "Bad Request")
                return
            }

            val delivered = LgmonNotifications.showAlert(context, payload)
            if (delivered) {
                writeStatus(out, 204, "No Content")
            } else {
                writeStatus(out, 403, "Forbidden")
            }
        }
    }

    private fun readUntilHeadersEnd(input: BufferedInputStream): ByteArray? {
        val buf = java.io.ByteArrayOutputStream(512)
        var state = 0
        while (buf.size() < 16 * 1024) {
            val b = input.read()
            if (b < 0) return null
            buf.write(b)
            state = when {
                state == 0 && b == '\r'.code -> 1
                state == 1 && b == '\n'.code -> 2
                state == 2 && b == '\r'.code -> 3
                state == 3 && b == '\n'.code -> return buf.toByteArray()
                b == '\r'.code -> 1
                else -> 0
            }
        }
        return null
    }

    private fun parsePayload(jsonText: String): AlertNotificationPayload? {
        return runCatching {
            val obj = JSONObject(jsonText)
            val title = obj.optString("title", "").trim()
            if (title.isEmpty()) return null
            val linesArr = obj.optJSONArray("lines")
            val lines = mutableListOf<String>()
            if (linesArr != null) {
                for (i in 0 until linesArr.length()) {
                    val item = linesArr.optString(i, "").trim()
                    if (item.isNotEmpty()) lines += item
                }
            }
            AlertNotificationPayload(
                title = title,
                message = obj.optString("message", "").trim(),
                lines = lines,
                attribution = obj.optString("attribution", "").trim(),
                tone = obj.optString("tone", "info").trim(),
                tag = obj.optString("tag", "").trim(),
                group = obj.optString("group", "").trim(),
                silent = obj.optBoolean("silent", false),
                suppressPopup = obj.optBoolean("suppressPopup", false),
                expireSeconds = obj.optInt("expireSeconds", 0),
                launchUrl = obj.optString("launchUrl", "").trim(),
            )
        }.getOrNull()
    }

    private fun writeStatus(out: OutputStream, code: Int, reason: String) {
        runCatching {
            val resp = "HTTP/1.1 $code $reason\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            out.write(resp.toByteArray(Charsets.ISO_8859_1))
            out.flush()
        }
    }
}
