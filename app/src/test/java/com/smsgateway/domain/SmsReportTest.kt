package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SmsReportTest {

    private val recu = mutableListOf<Pair<String, SmsReportId>>()
    private val resultats = mutableListOf<SegmentResult>()
    private val routeur = SmsReportRouter()
    private val envoye = SegmentResult(sent = true, delivered = false)

    private fun ecoute(envoi: String, nom: String) = routeur.register(envoi) { id, resultat ->
        recu += nom to id
        resultats += resultat
    }

    private fun accuse(envoi: String, segment: Int = 0) = SmsReportId(envoi, SmsReportKind.SENT, segment)

    // Identifiants d'envoi et noms d'action

    @Test
    fun chaque_envoi_recoit_un_identifiant_different() {
        val ids = List(1_000) { newSendId() }
        assertEquals(1_000, ids.toSet().size)
    }

    @Test
    fun l_identifiant_d_envoi_est_un_UUID_et_non_un_compteur_qui_repart_au_redemarrage() {
        val id = newSendId()
        assertTrue(id, UUID_PATTERN.matches(id))
    }

    @Test
    fun un_nom_d_action_redonne_exactement_l_accuse_d_origine() {
        val envoi = newSendId()
        SmsReportKind.values().forEach { type ->
            listOf(0, 1, 11).forEach { segment ->
                val id = SmsReportId(envoi, type, segment)
                assertEquals(id, parseSmsAction(id.toAction()))
            }
        }
    }

    @Test
    fun deux_accuses_differents_n_ont_jamais_le_meme_nom_d_action() {
        val accuses = List(2) { newSendId() }.flatMap { envoi ->
            SmsReportKind.values().flatMap { type -> (0..11).map { SmsReportId(envoi, type, it) } }
        }
        assertEquals(accuses.size, accuses.map { it.toAction() }.toSet().size)
    }

    @Test
    fun les_noms_d_action_sont_propres_a_l_application() {
        SmsReportKind.values().forEach { type ->
            val action = SmsReportId(newSendId(), type, 0).toAction()
            assertTrue(action, action.startsWith("com.smsgateway."))
        }
    }

    @Test
    fun une_action_etrangere_n_est_pas_un_accuse() {
        val valide = accuse(newSendId()).toAction()
        listOf(
            "",
            "android.intent.action.BOOT_COMPLETED",
            "com.smsgateway.",
            "com.smsgateway.AUTRE_CHOSE",
            valide.replace("com.smsgateway.", "com.autre."),
            valide.removePrefix("com.smsgateway."),
            "x$valide",
        ).forEach { action -> assertNull("action « $action »", parseSmsAction(action)) }
    }

    @Test
    fun une_action_mal_formee_n_est_pas_un_accuse() {
        val valide = accuse(newSendId()).toAction()
        listOf(
            "com.smsgateway.SMS_SENT",
            "com.smsgateway.SMS_DELIVERED",
            "com.smsgateway.SMS_SENT..",
            "$valide.abc",
            "$valide.",
        ).forEach { action -> assertNull("action « $action »", parseSmsAction(action)) }
    }

    // Aiguillage vers l'envoi encore suivi

    @Test
    fun un_accuse_est_remis_a_l_envoi_qui_l_attend() {
        ecoute("a", "interface")
        assertTrue(routeur.deliver(accuse("a", segment = 2), envoye))
        assertEquals(listOf("interface" to accuse("a", segment = 2)), recu)
        assertEquals(listOf(envoye), resultats)
    }

    @Test
    fun les_accuses_de_deux_envois_ne_se_croisent_jamais() {
        ecoute("a", "interface")
        ecoute("b", "agent")
        assertTrue(routeur.deliver(accuse("b"), envoye))
        assertTrue(routeur.deliver(accuse("a"), envoye))
        assertEquals(listOf("agent" to accuse("b"), "interface" to accuse("a")), recu)
    }

    @Test
    fun un_envoi_suivi_recoit_tous_ses_accuses_successifs() {
        ecoute("a", "agent")
        assertTrue(routeur.deliver(accuse("a"), envoye))
        assertTrue(routeur.deliver(SmsReportId("a", SmsReportKind.DELIVERED, 0), envoye))
        assertEquals(2, recu.size)
    }

    @Test
    fun un_accuse_d_un_envoi_inconnu_est_orphelin_et_n_atteint_aucun_envoi() {
        assertFalse(routeur.deliver(accuse("a"), envoye))
        ecoute("b", "agent")
        assertFalse(routeur.deliver(accuse("a"), envoye))
        assertTrue(recu.isEmpty())
    }

    @Test
    fun un_envoi_termine_ne_recoit_plus_rien_sans_affecter_les_autres() {
        ecoute("a", "interface")
        ecoute("b", "agent")
        routeur.unregister("a")
        routeur.unregister("jamais-enregistre")
        assertFalse(routeur.deliver(accuse("a"), envoye))
        assertTrue(recu.isEmpty())
        assertTrue(routeur.deliver(accuse("b"), envoye))
        assertEquals(listOf("agent" to accuse("b")), recu)
    }
}
