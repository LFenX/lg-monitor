package ink.lfen.lgmon

import android.app.ActivityManager
import android.content.Context
import android.net.TrafficStats
import android.os.StatFs
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * Periodically exports official non-root Android hardware metrics (RAM, internal storage,
 * TrafficStats network counters, uptime, and CPU cores) to a private JSON file consumed by
 * internal/collector/metrics_mobile.go.
 */
class AndroidTelemetryCollector(
    private val context: Context,
    private val outputFile: File,
) {
    private var scheduler: ScheduledExecutorService? = null

    fun start() {
        if (scheduler != null) return
        writeOnce()
        val exec = Executors.newSingleThreadScheduledExecutor { r ->
            Thread(r, "lgmon-android-telemetry").apply { isDaemon = true }
        }
        scheduler = exec
        exec.scheduleWithFixedDelay({ writeOnce() }, 5, 5, TimeUnit.SECONDS)
    }

    fun stop() {
        scheduler?.shutdownNow()
        scheduler = null
    }

    fun writeOnce() {
        runCatching {
            val am = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val memInfo = ActivityManager.MemoryInfo()
            am?.getMemoryInfo(memInfo)

            val totalRam = memInfo.totalMem.coerceAtLeast(0L)
            val availRam = memInfo.availMem.coerceIn(0L, totalRam)
            val usedRam = (totalRam - availRam).coerceAtLeast(0L)

            val statFs = StatFs(context.filesDir.absolutePath)
            val diskTotal = statFs.totalBytes.coerceAtLeast(0L)
            val diskFree = statFs.availableBytes.coerceIn(0L, diskTotal)
            val diskUsed = (diskTotal - diskFree).coerceAtLeast(0L)

            val tx = TrafficStats.getTotalTxBytes().let { if (it == TrafficStats.UNSUPPORTED.toLong() || it < 0) 0L else it }
            val rx = TrafficStats.getTotalRxBytes().let { if (it == TrafficStats.UNSUPPORTED.toLong() || it < 0) 0L else it }

            val payload = JSONObject().apply {
                put("cpuCores", Runtime.getRuntime().availableProcessors().coerceAtLeast(1))
                put("memoryTotal", totalRam)
                put("memoryAvailable", availRam)
                put("memoryUsed", usedRam)
                put("uptimeSeconds", (SystemClock.elapsedRealtime() / 1000L).coerceAtLeast(1L))
                put(
                    "disks",
                    JSONArray().put(
                        JSONObject().apply {
                            put("path", "/data")
                            put("total", diskTotal)
                            put("used", diskUsed)
                            put("free", diskFree)
                        }
                    )
                )
                if (tx > 0L || rx > 0L) {
                    put(
                        "networks",
                        JSONArray().put(
                            JSONObject().apply {
                                put("name", "android")
                                put("bytesSent", tx)
                                put("bytesReceived", rx)
                            }
                        )
                    )
                }
            }

            outputFile.parentFile?.mkdirs()
            val tmp = File(outputFile.parentFile, "${outputFile.name}.tmp")
            tmp.writeText(payload.toString(), Charsets.UTF_8)
            if (!tmp.renameTo(outputFile)) {
                outputFile.writeText(payload.toString(), Charsets.UTF_8)
                tmp.delete()
            }
        }
    }
}
