package ink.lfen.lgmon

import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat

/**
 * Optional Foreground Service that keeps the embedded lgmon engine alive in the background
 * with a minimal ongoing health summary notification.
 */
class LgmonService : Service() {

    override fun onCreate() {
        super.onCreate()
        LgmonNotifications.ensureChannels(this)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopForeground(STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE_SUMMARY -> {
                val summary = intent.getStringExtra(EXTRA_SUMMARY).orEmpty()
                val hasIssues = intent.getBooleanExtra(EXTRA_HAS_ISSUES, false)
                val notif = LgmonNotifications.buildServiceNotification(this, summary, hasIssues)
                val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                mgr?.notify(LgmonNotifications.SERVICE_NOTIFICATION_ID, notif)
                return START_STICKY
            }
            else -> {
                val summary = intent?.getStringExtra(EXTRA_SUMMARY)
                    ?: getString(R.string.service_starting)
                val notif = LgmonNotifications.buildServiceNotification(this, summary, false)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        LgmonNotifications.SERVICE_NOTIFICATION_ID,
                        notif,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
                    )
                } else {
                    startForeground(LgmonNotifications.SERVICE_NOTIFICATION_ID, notif)
                }
                LgmonEngine.ensureStarted(this)
                return START_STICKY
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    companion object {
        private const val ACTION_START = "ink.lfen.lgmon.action.START"
        private const val ACTION_STOP = "ink.lfen.lgmon.action.STOP"
        private const val ACTION_UPDATE_SUMMARY = "ink.lfen.lgmon.action.UPDATE_SUMMARY"
        private const val EXTRA_SUMMARY = "summary"
        private const val EXTRA_HAS_ISSUES = "has_issues"

        @Volatile
        private var lastSummary: String = ""

        @Volatile
        private var lastHasIssues: Boolean = false

        fun start(context: Context) {
            val intent = Intent(context, LgmonService::class.java).apply { action = ACTION_START }
            runCatching { ContextCompat.startForegroundService(context, intent) }
        }

        fun stop(context: Context) {
            lastSummary = ""
            val intent = Intent(context, LgmonService::class.java).apply { action = ACTION_STOP }
            runCatching { context.startService(intent) }
        }

        fun updateSummary(context: Context, summary: String, hasIssues: Boolean) {
            if (!LgmonPrefs(context).backgroundServiceEnabled) return
            if (summary == lastSummary && hasIssues == lastHasIssues) return
            lastSummary = summary
            lastHasIssues = hasIssues
            // Update the ongoing foreground notification directly without round-tripping startService()
            // on the main thread (avoids Android 12+ background start restrictions and Binder churn).
            runCatching {
                val appCtx = context.applicationContext
                LgmonNotifications.ensureChannels(appCtx)
                val notif = LgmonNotifications.buildServiceNotification(appCtx, summary, hasIssues)
                val mgr = appCtx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                mgr?.notify(LgmonNotifications.SERVICE_NOTIFICATION_ID, notif)
            }
        }
    }
}
