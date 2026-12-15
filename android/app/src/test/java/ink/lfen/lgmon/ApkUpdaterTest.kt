package ink.lfen.lgmon

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ApkUpdaterTest {

    @Test
    fun allowsOnlyOfficialGitHubHttpsApkUrls() {
        assertTrue(
            ApkUpdater.isAllowedDownloadUrl(
                "https://github.com/LFenX/lg-monitor/releases/download/v0.42.0/lgmon-android-0.42.0.apk"
            )
        )
        assertTrue(
            ApkUpdater.isAllowedDownloadUrl(
                "https://objects.githubusercontent.com/github-production-release-asset/lgmon-android-0.42.0.apk"
            )
        )
        assertFalse(ApkUpdater.isAllowedDownloadUrl("http://github.com/LFenX/lg-monitor/lgmon.apk"))
        assertFalse(ApkUpdater.isAllowedDownloadUrl("https://evil.example.com/lgmon-android-0.42.0.apk"))
        assertFalse(ApkUpdater.isAllowedDownloadUrl("https://github.com/LFenX/lg-monitor/releases/download/v0.42.0/lgmon.exe"))
    }

    @Test
    fun validatesSha256Format() {
        assertTrue(ApkUpdater.isValidSha256("a".repeat(64)))
        assertTrue(ApkUpdater.isValidSha256("0123456789ABCDEF".repeat(4)))
        assertFalse(ApkUpdater.isValidSha256("short"))
        assertFalse(ApkUpdater.isValidSha256("z".repeat(64)))
    }

    @Test
    fun extractsNotificationDeepLinkHash() {
        assertEquals(
            "#/alerts/abc-123/diagnostics",
            LgmonNotifications.extractRouteHash("http://127.0.0.1:7444/#/alerts/abc-123/diagnostics")
        )
        assertEquals("", LgmonNotifications.extractRouteHash("http://127.0.0.1:7444/"))
        assertEquals("", LgmonNotifications.extractRouteHash("http://127.0.0.1:7444/#invalid"))
    }
}
