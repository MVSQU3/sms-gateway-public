package com.smsgateway

import org.junit.Assert.assertEquals
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

// Le S10e tourne avec des builds debug : un composant exporté y serait ouvert à toute application
// du téléphone, sans les contrôles de l'agent (ADR 0005).
class DebugManifestTest {

    @Test
    fun leManifesteDebugNExporteAucunComposant() {
        val document = DocumentBuilderFactory.newInstance()
            .newDocumentBuilder()
            .parse(File("src/debug/AndroidManifest.xml"))

        val exportes = listOf("activity", "activity-alias", "service", "receiver", "provider")
            .flatMap { tag ->
                val nodes = document.getElementsByTagName(tag)
                (0 until nodes.length).map { nodes.item(it) as Element }
            }
            .filter { it.getAttribute("android:exported") == "true" }
            .map { it.getAttribute("android:name") }

        assertEquals(emptyList<String>(), exportes)
    }
}
