package com.smsgateway

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ScaffoldTest {

    private val projectDir: File = File(System.getProperty("user.dir"))

    private fun source(path: String) = File(projectDir, path)

    @Test
    fun manifest_declares_only_permissions_justified_by_adr() {
        val manifest = source("src/main/AndroidManifest.xml")
        assertTrue("AndroidManifest.xml absent", manifest.exists())
        val permissions = Regex("""<uses-permission[^>]*android:name="([^"]+)"""")
            .findAll(manifest.readText())
            .map { it.groupValues[1] }
            .toList()
        // SEND_SMS (ADR 0004) ; INTERNET, POST_NOTIFICATIONS, FOREGROUND_SERVICE et
        // FOREGROUND_SERVICE_SPECIAL_USE (ADR 0010, ces deux dernières ajoutées par #28) ;
        // RECEIVE_BOOT_COMPLETED et REQUEST_IGNORE_BATTERY_OPTIMIZATIONS (ADR 0013, #38) ;
        // WAKE_LOCK (ADR 0016, #39).
        val expected = listOf(
            "SEND_SMS",
            "INTERNET",
            "POST_NOTIFICATIONS",
            "FOREGROUND_SERVICE",
            "FOREGROUND_SERVICE_SPECIAL_USE",
            "RECEIVE_BOOT_COMPLETED",
            "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
            "WAKE_LOCK",
        ).map { "android.permission.$it" }
        assertEquals(expected, permissions)
    }

    @Test
    fun expected_packages_exist() {
        for (pkg in listOf("ui", "domain", "sms", "device")) {
            val dir = source("src/main/java/com/smsgateway/$pkg")
            assertTrue("package $pkg absent", dir.isDirectory)
            assertTrue("package $pkg vide", dir.listFiles().orEmpty().any { it.extension == "kt" })
        }
    }

    @Test
    fun domain_has_no_android_dependency() {
        val files = source("src/main/java/com/smsgateway/domain")
            .walkTopDown().filter { it.extension == "kt" }.toList()
        assertTrue("domain sans source", files.isNotEmpty())
        files.forEach { assertTrue("${it.name} importe android", !it.readText().contains("import android.")) }
    }
}
