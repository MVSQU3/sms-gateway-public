package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Reprise de l'agent au démarrage du téléphone (#38, US-26, ADR 0013). */
class AgentActivationTest {

    private val token = "smsgw_agent_" + "a".repeat(43)
    private val adresse = "ws://backend:3000/agent/ws"
    private val destination = AgentEndpoint(adresse, token)

    /** Une installation neuve : agent non activé, aucun échec. */
    private class MemoireActivation : ActivationStore {
        override var agentEnabled = false
        override var startFailed = false
    }

    private val memoire = MemoireActivation()
    private val actions = mutableListOf<String>()
    private val connexions = mutableListOf<AgentEndpoint>()
    private val journal = mutableListOf<String>()
    private var androidAccepte = true

    private val activation = AgentActivation(
        store = memoire,
        startService = {
            actions += "service"
            androidAccepte
        },
        startConnection = {
            actions += "connexion"
            connexions += it
        },
        stopConnection = { actions += "arrêt" },
        log = { journal += it },
    )

    private fun redemarrer(url: String = adresse, jeton: String = token) =
        activation.resume(BOOT_COMPLETED_ACTION, url, jeton)

    @Test
    fun l_action_attendue_est_celle_de_la_fin_du_demarrage_d_android() {
        assertEquals("android.intent.action.BOOT_COMPLETED", BOOT_COMPLETED_ACTION)
    }

    @Test
    fun quand_l_utilisateur_demarre_l_agent_son_activation_est_memorisee() {
        activation.userStarted()
        assertTrue(memoire.agentEnabled)
    }

    @Test
    fun quand_l_utilisateur_arrete_l_agent_l_activation_et_l_echec_sont_effaces_sans_rien_couper() {
        memoire.agentEnabled = true
        memoire.startFailed = true
        activation.userStopped()
        assertFalse(memoire.agentEnabled)
        assertFalse(memoire.startFailed)
        assertEquals(emptyList<String>(), actions)
    }

    @Test
    fun le_service_est_demarre_avant_la_connexion() {
        assertTrue(activation.start(destination))
        assertEquals(listOf("service", "connexion"), actions)
        assertEquals(listOf(destination), connexions)
    }

    @Test
    fun un_demarrage_reussi_efface_l_echec_precedent() {
        memoire.startFailed = true
        activation.start(destination)
        assertFalse(memoire.startFailed)
    }

    @Test
    fun si_android_refuse_le_service_aucune_connexion_n_est_ouverte_et_l_echec_est_memorise() {
        androidAccepte = false
        assertFalse(activation.start(destination))
        assertEquals(listOf("service"), actions)
        assertTrue(memoire.startFailed)
    }

    @Test
    fun un_refus_de_demarrage_ne_desactive_pas_l_agent() {
        activation.userStarted()
        androidAccepte = false
        activation.start(destination)
        assertTrue(memoire.agentEnabled)
    }

    @Test
    fun sur_une_installation_neuve_le_demarrage_du_telephone_ne_lance_rien() {
        redemarrer()
        assertEquals(emptyList<String>(), actions)
        assertFalse(memoire.agentEnabled)
        assertFalse(memoire.startFailed)
    }

    @Test
    fun sur_une_installation_neuve_sans_configuration_aucun_echec_n_est_signale() {
        redemarrer(url = "", jeton = "")
        assertEquals(emptyList<String>(), actions)
        assertFalse(memoire.startFailed)
    }

    @Test
    fun toute_autre_action_que_la_fin_du_demarrage_est_ignoree() {
        memoire.agentEnabled = true
        val autres = listOf(
            null,
            "",
            "android.intent.action.LOCKED_BOOT_COMPLETED",
            "android.intent.action.MY_PACKAGE_REPLACED",
            "android.intent.action.MAIN",
        )
        autres.forEach { activation.resume(it, adresse, token) }
        assertEquals(emptyList<String>(), actions)
        assertTrue(memoire.agentEnabled)
        assertFalse(memoire.startFailed)
    }

    @Test
    fun un_agent_active_reprend_au_demarrage_du_telephone_service_puis_connexion() {
        memoire.agentEnabled = true
        redemarrer()
        assertEquals(listOf("service", "connexion"), actions)
        assertEquals(adresse, connexions.single().url)
        assertEquals(token, connexions.single().token)
        assertTrue(memoire.agentEnabled)
        assertFalse(memoire.startFailed)
    }

    @Test
    fun la_reprise_utilise_la_configuration_enregistree_normalisee() {
        memoire.agentEnabled = true
        redemarrer(url = "  ws://backend:3000/ ", jeton = " $token ")
        assertEquals(adresse, connexions.single().url)
        assertEquals(token, connexions.single().token)
    }

    @Test
    fun apres_un_arret_par_l_utilisateur_le_demarrage_du_telephone_ne_lance_rien() {
        activation.userStarted()
        activation.userStopped()
        redemarrer()
        assertEquals(emptyList<String>(), actions)
        assertFalse(memoire.startFailed)
    }

    @Test
    fun une_adresse_enregistree_invalide_ne_demarre_rien_et_signale_l_echec() {
        memoire.agentEnabled = true
        redemarrer(url = "http://backend:3000")
        assertEquals(emptyList<String>(), actions)
        assertTrue(memoire.startFailed)
        assertTrue(memoire.agentEnabled)
    }

    @Test
    fun un_token_enregistre_absent_ne_demarre_rien_et_signale_l_echec() {
        memoire.agentEnabled = true
        redemarrer(jeton = "")
        assertEquals(emptyList<String>(), actions)
        assertTrue(memoire.startFailed)
        assertTrue(memoire.agentEnabled)
    }

    @Test
    fun un_refus_au_demarrage_du_telephone_n_est_pas_retente_et_garde_l_agent_active() {
        memoire.agentEnabled = true
        androidAccepte = false
        redemarrer()
        assertEquals(listOf("service"), actions)
        assertTrue(memoire.startFailed)
        assertTrue(memoire.agentEnabled)
    }

    @Test
    fun un_refus_signale_par_le_service_coupe_la_connexion_et_memorise_l_echec() {
        memoire.agentEnabled = true
        activation.serviceRefused()
        assertEquals(listOf("arrêt"), actions)
        assertTrue(memoire.startFailed)
        assertTrue(memoire.agentEnabled)
    }

    @Test
    fun un_refus_signale_par_le_service_ne_reactive_pas_un_agent_arrete() {
        activation.serviceRefused()
        assertFalse(memoire.agentEnabled)
    }

    @Test
    fun un_refus_de_demarrage_est_consigne_au_journal() {
        androidAccepte = false
        activation.start(destination)
        assertTrue(journal.isNotEmpty())
    }

    @Test
    fun le_journal_ne_contient_jamais_le_token() {
        activation.userStarted()
        redemarrer()
        redemarrer(url = "adresse invalide")
        androidAccepte = false
        redemarrer()
        activation.serviceRefused()
        activation.userStopped()
        assertTrue(journal.isNotEmpty())
        assertFalse(journal.any { token in it })
    }

    @Test
    fun un_agent_remplace_par_un_autre_ne_reprend_plus_au_demarrage_du_telephone() {
        activation.userStarted()
        activation.refused(StopReason.REPLACED)
        redemarrer()
        assertFalse(memoire.agentEnabled)
        assertEquals(emptyList<String>(), actions)
    }

    @Test
    fun un_token_revoque_desactive_la_reprise() {
        activation.userStarted()
        activation.refused(StopReason.REVOKED)
        assertFalse(memoire.agentEnabled)
    }

    @Test
    fun un_refus_401_garde_l_agent_active_car_le_serveur_peut_etre_corrige() {
        activation.userStarted()
        activation.refused(StopReason.UNAUTHORIZED)
        assertTrue(memoire.agentEnabled)
    }

    @Test
    fun un_refus_du_backend_ne_coupe_ni_ne_signale_rien_de_plus() {
        activation.refused(StopReason.REPLACED)
        assertEquals(emptyList<String>(), actions)
        assertFalse(memoire.startFailed)
    }
}
