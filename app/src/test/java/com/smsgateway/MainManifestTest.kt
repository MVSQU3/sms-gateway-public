package com.smsgateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

// Toute permission ajoutée au manifeste exige un ADR : #38 ajoute les deux de l'ADR 0013.
class MainManifestTest {

    private val document = DocumentBuilderFactory.newInstance()
        .newDocumentBuilder()
        .parse(File("src/main/AndroidManifest.xml"))

    private fun elements(tag: String): List<Element> {
        val nodes = document.getElementsByTagName(tag)
        return (0 until nodes.length).map { nodes.item(it) as Element }
    }

    private fun permissions() = elements("uses-permission").map { it.getAttribute("android:name") }

    private fun recepteurDeDemarrage(): Element {
        val trouves = elements("receiver").filter { it.getAttribute("android:name") == ".agent.BootReceiver" }
        assertEquals("récepteurs .agent.BootReceiver déclarés", 1, trouves.size)
        return trouves.single()
    }

    @Test
    fun lApplicationDeclareLaPermissionDeRepriseAuDemarrage() {
        assertTrue("android.permission.RECEIVE_BOOT_COMPLETED" in permissions())
    }

    @Test
    fun lApplicationDeclareLaPermissionDuWakelockPartiel() {
        assertTrue("android.permission.WAKE_LOCK" in permissions())
    }

    @Test
    fun lApplicationDeclareLaPermissionDeDemanderLExemptionDeBatterie() {
        assertTrue("android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS" in permissions())
    }

    @Test
    fun lApplicationNeDeclareAucuneAutrePermissionQueCellesDecidees() {
        val attendues = listOf(
            "SEND_SMS",
            "INTERNET",
            "POST_NOTIFICATIONS",
            "FOREGROUND_SERVICE",
            "FOREGROUND_SERVICE_SPECIAL_USE",
            "RECEIVE_BOOT_COMPLETED",
            "REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
            "WAKE_LOCK",
        ).map { "android.permission.$it" }

        assertEquals(attendues.sorted(), permissions().sorted())
    }

    @Test
    fun leRecepteurDeDemarrageNEstPasExporte() {
        assertEquals("false", recepteurDeDemarrage().getAttribute("android:exported"))
    }

    @Test
    fun leRecepteurDeDemarrageAttendLeDeverrouillageDuTelephone() {
        assertFalse(recepteurDeDemarrage().hasAttribute("android:directBootAware"))
    }

    @Test
    fun leRecepteurDeDemarrageNEcouteQueLaFinDuDemarrage() {
        val nodes = recepteurDeDemarrage().getElementsByTagName("action")
        val actions = (0 until nodes.length).map { (nodes.item(it) as Element).getAttribute("android:name") }

        assertEquals(listOf("android.intent.action.BOOT_COMPLETED"), actions)
    }
}
