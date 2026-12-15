package ink.lfen.lgmon

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import android.util.Log
import org.json.JSONObject
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.Proxy
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

sealed class EngineState {
    data object Idle : EngineState()
    data object Starting : EngineState()
    data class Running(val url: String) : EngineState()
    data class Failed(val message: String, val logs: String) : EngineState()
}

/**
 * Singleton lifecycle controller for the embedded pure-Go lgmon binary (liblgmon.so).
 * Runs lgmon inside the app's private sandbox with Android-adapted DNS, CA trust store,
 * telemetry export, and structured alert notifications.
 */
object LgmonEngine {
    private const val TAG = "LgmonEngine"
    private const val BINARY_NAME = "liblgmon.so"

    private val lock = Any()
    private val wantedRunning = AtomicBoolean(false)
    private val stateRef = AtomicReference<EngineState>(EngineState.Idle)
    private val listeners = CopyOnWriteArrayList<(EngineState) -> Unit>()

    private var dnsProxy: LocalDnsProxy? = null
    private var notifyBridge: NotificationBridgeServer? = null
    private var telemetry: AndroidTelemetryCollector? = null
    private var process: Process? = null
    private var supervisorThread: Thread? = null
    private val recentLogs = ArrayDeque<String>(100)

    val state: EngineState
        get() = stateRef.get()

    val currentUrl: String?
        get() = (stateRef.get() as? EngineState.Running)?.url

    fun addListener(listener: (EngineState) -> Unit) {
        listeners += listener
        listener(stateRef.get())
    }

    fun removeListener(listener: (EngineState) -> Unit) {
        listeners -= listener
    }

    private fun publish(next: EngineState) {
        stateRef.set(next)
        for (l in listeners) {
            runCatching { l(next) }
        }
    }

    fun ensureStarted(context: Context) {
        val appCtx = context.applicationContext
        synchronized(lock) {
            if (wantedRunning.get() && (stateRef.get() is EngineState.Running || stateRef.get() is EngineState.Starting)) {
                return
            }
            wantedRunning.set(true)
            publish(EngineState.Starting)
            val thread = Thread({ superviseLoop(appCtx) }, "lgmon-engine-supervisor").apply {
                isDaemon = true
            }
            supervisorThread = thread
            thread.start()
        }
    }

    fun restart(context: Context) {
        val appCtx = context.applicationContext
        Thread({
            stop()
            ensureStarted(appCtx)
        }, "lgmon-engine-restart").apply { isDaemon = true }.start()
    }

    fun stop() {
        val oldProcess: Process?
        val oldThread: Thread?
        synchronized(lock) {
            wantedRunning.set(false)
            oldProcess = process
            process = null
            oldThread = supervisorThread
            supervisorThread = null
            telemetry?.stop()
            telemetry = null
            notifyBridge?.stop()
            notifyBridge = null
            dnsProxy?.stop()
            dnsProxy = null
        }
        if (oldProcess != null) {
            runCatching {
                oldProcess.destroy()
                if (!oldProcess.waitFor(3, TimeUnit.SECONDS)) {
                    oldProcess.destroyForcibly()
                }
            }
        }
        oldThread?.interrupt()
        publish(EngineState.Idle)
    }

    fun tailLogs(): String = synchronized(recentLogs) {
        recentLogs.joinToString("\n")
    }

    private fun appendLog(line: String) {
        val clean = line.trimEnd()
        if (clean.isEmpty()) return
        synchronized(recentLogs) {
            if (recentLogs.size >= 80) recentLogs.removeFirst()
            recentLogs.addLast(clean)
        }
        Log.d(TAG, clean)
    }

    private fun superviseLoop(context: Context) {
        var attempt = 0
        while (wantedRunning.get()) {
            try {
                runOneCycle(context)
                attempt = 0
            } catch (e: InterruptedException) {
                break
            } catch (e: Throwable) {
                attempt++
                val msg = e.message ?: e.javaClass.simpleName
                appendLog("engine failure (#$attempt): $msg")
                if (!wantedRunning.get()) break
                publish(EngineState.Failed(msg, tailLogs()))
                val backoffMs = (1000L * (1 shl attempt.coerceAtMost(4))).coerceAtMost(15_000L)
                try {
                    Thread.sleep(backoffMs)
                } catch (_: InterruptedException) {
                    break
                }
                if (wantedRunning.get()) {
                    publish(EngineState.Starting)
                }
            }
        }
    }

    private fun runOneCycle(context: Context) {
        val binary = File(context.applicationInfo.nativeLibraryDir, BINARY_NAME)
        if (!binary.exists()) {
            throw IllegalStateException("未找到内置引擎文件 ${binary.absolutePath}，请重新安装对应架构的 APK")
        }

        val homeDir = File(context.filesDir, "lgmon-home").apply {
            mkdirs()
            File(this, "config").mkdirs()
            File(this, "data").mkdirs()
            File(this, "logs").mkdirs()
            File(this, "tmp").mkdirs()
        }
        val tmpDir = File(context.cacheDir, "tmp").apply { mkdirs() }
        val readyFile = File(homeDir, "data/runtime-ready.json")
        val metricsFile = File(homeDir, "data/android-metrics.json")
        readyFile.delete()

        val prefs = LgmonPrefs(context)
        val dns = LocalDnsProxy().also { it.start() }
        val bridge = NotificationBridgeServer(context).also { it.start() }
        val collector = AndroidTelemetryCollector(context, metricsFile).also { it.start() }

        synchronized(lock) {
            if (!wantedRunning.get()) {
                collector.stop(); bridge.stop(); dns.stop()
                return
            }
            dnsProxy = dns
            notifyBridge = bridge
            telemetry = collector
        }

        var startedProc: Process? = null
        try {
            val env = buildEnvironment(context, prefs, homeDir, tmpDir, dns, bridge, metricsFile, readyFile)
            ensureLocalAdminToken(binary, homeDir, env, prefs)

            val pb = ProcessBuilder(
                binary.absolutePath,
                "run",
                "--role", "both",
                "--no-tray",
                "--no-window",
                "--listen", "127.0.0.1:0",
                "--home", homeDir.absolutePath,
            ).apply {
                directory(homeDir)
                redirectErrorStream(true)
                environment().putAll(env)
            }

            val proc = pb.start()
            startedProc = proc
            synchronized(lock) {
                if (!wantedRunning.get()) {
                    proc.destroyForcibly()
                    return
                }
                process = proc
            }

            val logReader = Thread({
                runCatching {
                    BufferedReader(InputStreamReader(proc.inputStream, Charsets.UTF_8)).use { reader ->
                        var line: String?
                        while (reader.readLine().also { line = it } != null) {
                            appendLog(line!!)
                        }
                    }
                }
            }, "lgmon-engine-logs").apply { isDaemon = true }
            logReader.start()

            val readyUrl = waitForReady(proc, readyFile, 30_000L)
            if (readyUrl == null) {
                val exit = runCatching { proc.exitValue() }.getOrNull()
                throw IllegalStateException(
                    if (exit != null) "lgmon 引擎提前退出（exit=$exit）" else "等待 lgmon 引擎就绪超时"
                )
            }

            publish(EngineState.Running(readyUrl))
            val exitCode = proc.waitFor()
            if (wantedRunning.get()) {
                throw IllegalStateException("lgmon 引擎意外退出（exit=$exitCode）")
            }
        } finally {
            val toKill = startedProc
            if (toKill != null && toKill.isAlive) {
                runCatching {
                    toKill.destroy()
                    if (!toKill.waitFor(2, TimeUnit.SECONDS)) {
                        toKill.destroyForcibly()
                    }
                }
            }
            synchronized(lock) {
                if (process === toKill) {
                    process = null
                }
                telemetry?.stop(); telemetry = null
                notifyBridge?.stop(); notifyBridge = null
                dnsProxy?.stop(); dnsProxy = null
            }
        }
    }

    private fun buildEnvironment(
        context: Context,
        prefs: LgmonPrefs,
        homeDir: File,
        tmpDir: File,
        dns: LocalDnsProxy,
        bridge: NotificationBridgeServer,
        metricsFile: File,
        readyFile: File,
    ): Map<String, String> {
        val (sysDns, localIps) = readActiveNetworkInfo(context)
        val model = formatDeviceModel()
        val osLabel = "Android ${Build.VERSION.RELEASE.orEmpty().trim()}".trim()

        return linkedMapOf(
            "LGMON_ANDROID" to "1",
            "LGMON_HOME" to homeDir.absolutePath,
            "HOME" to homeDir.absolutePath,
            "TMPDIR" to tmpDir.absolutePath,
            "XDG_CACHE_HOME" to context.cacheDir.absolutePath,
            "SSL_CERT_DIR" to "/apex/com.android.conscrypt/cacerts:/system/etc/security/cacerts",
            "LGMON_DNS_ADDR" to dns.address,
            "LGMON_DNS_SERVERS" to sysDns.joinToString(","),
            "LGMON_LOCAL_IPS" to localIps.joinToString(","),
            "LGMON_OS_LABEL" to osLabel,
            "LGMON_MACHINE_ID" to prefs.stableMachineId(),
            "LGMON_HOSTNAME" to model,
            "LGMON_ANDROID_METRICS" to metricsFile.absolutePath,
            "LGMON_ANDROID_NOTIFY_URL" to bridge.url,
            "LGMON_ANDROID_NOTIFY_SECRET" to bridge.secret,
            "LGMON_READY_FILE" to readyFile.absolutePath,
            "GOMEMLIMIT" to "96MiB",
            "GOGC" to "60",
        )
    }

    private fun ensureLocalAdminToken(
        binary: File,
        homeDir: File,
        env: Map<String, String>,
        prefs: LgmonPrefs,
    ) {
        if (prefs.localAdminToken.isNotBlank()) return
        runCatching {
            val pb = ProcessBuilder(
                binary.absolutePath,
                "token", "create",
                "--scope", "admin",
                "--name", "android-app",
                "--home", homeDir.absolutePath,
                "--json",
            ).apply {
                directory(homeDir)
                redirectErrorStream(false)
                environment().putAll(env)
            }
            val proc = pb.start()
            val outBuf = StringBuilder()
            val errBuf = StringBuilder()
            val outThread = Thread {
                runCatching { outBuf.append(proc.inputStream.bufferedReader(Charsets.UTF_8).readText()) }
            }.apply { isDaemon = true; start() }
            val errThread = Thread {
                runCatching { errBuf.append(proc.errorStream.bufferedReader(Charsets.UTF_8).readText()) }
            }.apply { isDaemon = true; start() }
            val finished = proc.waitFor(20, TimeUnit.SECONDS)
            if (!finished) {
                proc.destroyForcibly()
                appendLog("local admin token bootstrap timed out")
                return
            }
            outThread.join(1000)
            errThread.join(1000)
            val stdout = outBuf.toString()
            val stderr = errBuf.toString()
            if (proc.exitValue() == 0 && stdout.isNotBlank()) {
                val parsed = JSONObject(stdout.trim())
                val tok = parsed.optString("token", "").trim()
                if (tok.isNotEmpty()) {
                    prefs.localAdminToken = tok
                    appendLog("local admin token bootstrapped")
                }
            } else if (stderr.isNotBlank()) {
                appendLog("local admin token bootstrap exit=${proc.exitValue()}: ${stderr.trim()}")
            }
        }.onFailure {
            appendLog("local admin token bootstrap skipped: ${it.message}")
        }
    }

    private fun waitForReady(proc: Process, readyFile: File, timeoutMs: Long): String? {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (wantedRunning.get() && System.currentTimeMillis() < deadline) {
            if (!proc.isAlive) return null
            if (readyFile.exists() && readyFile.length() > 0) {
                val url = runCatching {
                    val obj = JSONObject(readyFile.readText(Charsets.UTF_8))
                    obj.optString("url", "").trim().trimEnd('/')
                }.getOrNull()
                if (!url.isNullOrBlank() && probeReady(url)) {
                    return url
                }
            }
            Thread.sleep(60)
        }
        return null
    }

    private fun probeReady(baseUrl: String): Boolean {
        return runCatching {
            val conn = (URL("$baseUrl/").openConnection(Proxy.NO_PROXY) as HttpURLConnection).apply {
                connectTimeout = 800
                readTimeout = 800
                requestMethod = "HEAD"
            }
            try {
                conn.responseCode in 200..399
            } finally {
                conn.disconnect()
            }
        }.getOrDefault(false)
    }

    private fun readActiveNetworkInfo(context: Context): Pair<List<String>, List<String>> {
        val dnsList = mutableListOf<String>()
        val ipList = mutableListOf<String>()
        runCatching {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val network = cm?.activeNetwork
            val props = if (network != null) cm.getLinkProperties(network) else null
            props?.dnsServers?.forEach { addr: InetAddress ->
                addr.hostAddress?.takeIf { it.isNotBlank() }?.let { dnsList += it }
            }
            props?.linkAddresses?.forEach { link ->
                link.address?.hostAddress?.substringBefore('%')?.takeIf { it.isNotBlank() }?.let { ipList += it }
            }
        }
        return dnsList to ipList
    }

    fun formatDeviceModel(): String {
        val rawMfg = Build.MANUFACTURER.orEmpty().trim()
        val manufacturer = if (rawMfg.equals("unknown", ignoreCase = true) || rawMfg.equals("generic", ignoreCase = true)) "" else rawMfg
        val model = Build.MODEL.orEmpty().trim()
        return when {
            model.isEmpty() -> "Android"
            manufacturer.isEmpty() -> model
            model.startsWith(manufacturer, ignoreCase = true) -> model
            else -> "${manufacturer.replaceFirstChar { it.uppercase() }} $model"
        }
    }
}
