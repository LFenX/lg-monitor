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
    fun verifiesCachedApkChecksumBeforeReuse() {
        val tempFile = java.io.File.createTempFile("lgmon-test-apk-", ".apk")
        try {
            tempFile.writeBytes("fake-apk-bytes-v0.42.2".toByteArray())
            val digest = ApkUpdater.sha256File(tempFile)
            assertTrue(ApkUpdater.hasVerifiedCachedApk(tempFile, digest))
            assertTrue(ApkUpdater.hasVerifiedCachedApk(tempFile, digest.uppercase()))
            assertFalse(ApkUpdater.hasVerifiedCachedApk(tempFile, "0".repeat(64)))
            assertFalse(ApkUpdater.hasVerifiedCachedApk(tempFile, "invalid"))
            tempFile.delete()
            assertFalse(ApkUpdater.hasVerifiedCachedApk(tempFile, digest))
        } finally {
            tempFile.delete()
        }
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
