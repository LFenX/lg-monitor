package ink.lfen.lgmon

import android.app.Application

class LgmonApp : Application() {
    override fun onCreate() {
        super.onCreate()
        LgmonNotifications.ensureChannels(this)
    }
}
