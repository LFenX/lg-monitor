package ink.lfen.lgmon

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat

data class AlertNotificationPayload(
    val title: String,
    val message: String,
    val lines: List<String>,
    val attribution: String,
    val tone: String,
    val tag: String,
    val group: String,
    val silent: Boolean,
    val suppressPopup: Boolean,
    val expireSeconds: Int,
    val launchUrl: String,
)

object LgmonNotifications {
    const val CHANNEL_SERVICE = "lgmon_service"
    const val CHANNEL_CRITICAL = "lgmon_alerts_critical"
    const val CHANNEL_WARNING = "lgmon_alerts_warning"
    const val CHANNEL_INFO = "lgmon_alerts_info"
    const val CHANNEL_RESOLVED = "lgmon_alerts_resolved"

    const val SERVICE_NOTIFICATION_ID = 1001
    const val EXTRA_ROUTE_HASH = "ink.lfen.lgmon.EXTRA_ROUTE_HASH"

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

        val serviceCh = NotificationChannel(
            CHANNEL_SERVICE,
            context.getString(R.string.channel_service_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.channel_service_desc)
            setShowBadge(false)
            enableLights(false)
            enableVibration(false)
        }

        val criticalCh = NotificationChannel(
            CHANNEL_CRITICAL,
            context.getString(R.string.channel_critical_name),
            NotificationManager.IMPORTANCE_HIGH,
        ).apply {
            description = context.getString(R.string.channel_critical_desc)
            enableLights(true)
            lightColor = Color.parseColor("#C96442")
            enableVibration(true)
        }

        val warningCh = NotificationChannel(
            CHANNEL_WARNING,
            context.getString(R.string.channel_warning_name),
            NotificationManager.IMPORTANCE_DEFAULT,
        ).apply {
            description = context.getString(R.string.channel_warning_desc)
            enableLights(true)
            lightColor = Color.parseColor("#D97706")
        }

        val infoCh = NotificationChannel(
            CHANNEL_INFO,
            context.getString(R.string.channel_info_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.channel_info_desc)
        }

        val resolvedCh = NotificationChannel(
            CHANNEL_RESOLVED,
            context.getString(R.string.channel_resolved_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = context.getString(R.string.channel_resolved_desc)
            enableVibration(false)
            setSound(null, null)
        }

        mgr.createNotificationChannels(listOf(serviceCh, criticalCh, warningCh, infoCh, resolvedCh))
    }

    fun hasPostPermission(context: Context): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                return false
            }
        }
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }

    fun buildServiceNotification(context: Context, summary: String, hasIssues: Boolean): Notification {
        ensureChannels(context)
        val openIntent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pi = PendingIntent.getActivity(
            context,
            SERVICE_NOTIFICATION_ID,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(context, CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.ic_stat_lgmon)
            .setColor(Color.parseColor(if (hasIssues) "#DC2626" else "#C96442"))
            .setContentTitle("lgmon")
            .setContentText(summary.ifBlank { context.getString(R.string.service_running_default) })
            .setOngoing(true)
            .setSilent(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(pi)
            .build()
    }

    fun showAlert(context: Context, payload: AlertNotificationPayload): Boolean {
        if (!hasPostPermission(context)) return false
        ensureChannels(context)

        val channel = when (payload.tone.lowercase()) {
            "critical" -> CHANNEL_CRITICAL
            "warning" -> CHANNEL_WARNING
            "resolved" -> CHANNEL_RESOLVED
            else -> CHANNEL_INFO
        }
        val accent = when (payload.tone.lowercase()) {
            "critical" -> "#DC2626"
            "warning" -> "#D97706"
            "resolved" -> "#2F855A"
            else -> "#C96442"
        }

        val bodyText = when {
            payload.lines.isNotEmpty() -> payload.lines.joinToString("\n")
            payload.message.isNotBlank() -> payload.message
            else -> payload.attribution
        }

        val routeHash = extractRouteHash(payload.launchUrl)
        val notifId = if (payload.tag.isNotBlank()) {
            2000 + (payload.tag.hashCode() and 0x7FFF)
        } else {
            2000 + (System.currentTimeMillis().toInt() and 0x7FFF)
        }

        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (routeHash.isNotEmpty()) putExtra(EXTRA_ROUTE_HASH, routeHash)
        }
        val pi = PendingIntent.getActivity(
            context,
            notifId,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val builder = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat_lgmon)
            .setColor(Color.parseColor(accent))
            .setContentTitle(payload.title)
            .setContentText(bodyText.lineSequence().firstOrNull().orEmpty())
            .setAutoCancel(true)
            .setContentIntent(pi)
            .setSilent(payload.silent || payload.suppressPopup)
            .setPriority(
                when (channel) {
                    CHANNEL_CRITICAL -> NotificationCompat.PRIORITY_HIGH
                    CHANNEL_WARNING -> NotificationCompat.PRIORITY_DEFAULT
                    else -> NotificationCompat.PRIORITY_LOW
                }
            )

        if (bodyText.contains('\n') || bodyText.length > 48) {
            builder.setStyle(NotificationCompat.BigTextStyle().bigText(bodyText))
        }
        if (payload.attribution.isNotBlank()) {
            builder.setSubText(payload.attribution)
        }
        if (payload.group.isNotBlank()) {
            builder.setGroup(payload.group)
        }
        if (payload.expireSeconds > 0 && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder.setTimeoutAfter(payload.expireSeconds * 1000L)
        }

        return runCatching {
            NotificationManagerCompat.from(context).notify(
                payload.tag.ifBlank { null },
                notifId,
                builder.build(),
            )
            true
        }.getOrDefault(false)
    }

    internal fun extractRouteHash(launchUrl: String): String {
        val idx = launchUrl.indexOf('#')
        if (idx < 0) return ""
        val frag = launchUrl.substring(idx).trim()
        return if (frag.startsWith("#/")) frag else ""
    }
}
