package ink.lfen.lgmon

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val action = intent.action ?: return
        if (action == Intent.ACTION_BOOT_COMPLETED || action == Intent.ACTION_MY_PACKAGE_REPLACED) {
            val prefs = LgmonPrefs(context)
            if (prefs.mode == LgmonPrefs.MODE_LOCAL && prefs.backgroundServiceEnabled) {
                LgmonService.start(context)
            }
        }
    }
}
