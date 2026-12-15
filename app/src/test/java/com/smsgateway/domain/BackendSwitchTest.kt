package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Test

/** Changement d'adresse du backend (#37, US-25). */
class BackendSwitchTest {

    private val token = "smsgw_agent_" + "a".repeat(43)
    private val autreToken = "smsgw_agent_" + "b".repeat(43)
    private val ancien = AgentEndpoint("ws://ancien:3000/agent/ws", token)
    private val nouveau = AgentEndpoint("ws://nouveau:3000/agent/ws", autreToken)
    private val troisieme = AgentEndpoint("ws://troisieme:3000/agent/ws", autreToken)

    private var adresseEnregistree = ancien.url
    private val actions = mutableListOf<String>()
    private val connexions = mutableListOf<AgentEndpoint>()

    /** Les détachements demandés, dans l'ordre ; le test choisit quand ils se terminent. */
    private val detachements = mutableListOf<(Boolean) -> Unit>()

    private val bascule = BackendSwitch(
        savedUrl = { adresseEnregistree },
        stopConnection = { actions += "arrêt" },
        detach = { done ->
            actions += "détachement"
            detachements += done
        },
        connect = {
            actions += "connexion ${it.url}"
            connexions += it
            adresseEnregistree = it.url
        },
        onFailure = { actions += "échec" },
    )

    @Test
    fun la_premiere_saisie_connecte_aussitot_sans_arret_ni_detachement() {
        adresseEnregistree = ""
        bascule.connect(nouveau)
        assertEquals(listOf("connexion ${nouveau.url}"), actions)
        assertEquals(listOf(nouveau), connexions)
    }

    @Test
    fun la_meme_adresse_connecte_aussitot_sans_arret_ni_detachement() {
        bascule.connect(ancien)
        assertEquals(listOf("connexion ${ancien.url}"), actions)
    }

    @Test
    fun un_changement_de_token_seul_n_entraine_aucun_detachement() {
        val renouvele = AgentEndpoint(ancien.url, autreToken)
        bascule.connect(renouvele)
        assertEquals(listOf("connexion ${ancien.url}"), actions)
        assertEquals(listOf(renouvele), connexions)
    }

    @Test
    fun une_nouvelle_adresse_coupe_la_connexion_puis_detache_avant_de_connecter() {
        bascule.connect(nouveau)
        assertEquals(listOf("arrêt", "détachement"), actions)
        detachements.single()(true)
        assertEquals(listOf("arrêt", "détachement", "connexion ${nouveau.url}"), actions)
        assertEquals(listOf(nouveau), connexions)
    }

    @Test
    fun si_le_detachement_echoue_le_nouveau_backend_n_est_pas_connecte_et_l_echec_est_signale() {
        bascule.connect(nouveau)
        detachements.single()(false)
        assertEquals(listOf("arrêt", "détachement", "échec"), actions)
        assertEquals(ancien.url, adresseEnregistree)
    }

    @Test
    fun apres_un_echec_un_nouvel_essai_detache_de_nouveau() {
        bascule.connect(nouveau)
        detachements[0](false)
        actions.clear()
        bascule.connect(nouveau)
        detachements[1](true)
        assertEquals(listOf("arrêt", "détachement", "connexion ${nouveau.url}"), actions)
    }

    @Test
    fun une_fois_la_nouvelle_adresse_enregistree_la_reconnexion_ne_detache_plus() {
        bascule.connect(nouveau)
        detachements.single()(true)
        actions.clear()
        bascule.connect(nouveau)
        assertEquals(listOf("connexion ${nouveau.url}"), actions)
    }

    @Test
    fun un_detachement_termine_immediatement_connecte_aussi() {
        val immediat = BackendSwitch(
            savedUrl = { ancien.url },
            stopConnection = { actions += "arrêt" },
            detach = { done ->
                actions += "détachement"
                done(true)
            },
            connect = { actions += "connexion ${it.url}" },
            onFailure = { actions += "échec" },
        )
        immediat.connect(nouveau)
        assertEquals(listOf("arrêt", "détachement", "connexion ${nouveau.url}"), actions)
    }

    @Test
    fun une_deconnexion_pendant_le_detachement_annule_la_connexion() {
        bascule.connect(nouveau)
        bascule.cancel()
        detachements.single()(true)
        assertEquals(emptyList<AgentEndpoint>(), connexions)
    }

    @Test
    fun une_deconnexion_pendant_le_detachement_annule_aussi_le_signalement_d_echec() {
        bascule.connect(nouveau)
        bascule.cancel()
        detachements.single()(false)
        assertEquals(listOf("arrêt", "détachement"), actions)
    }

    @Test
    fun une_deconnexion_sans_changement_en_cours_n_empeche_pas_la_connexion_suivante() {
        bascule.cancel()
        bascule.connect(nouveau)
        detachements.single()(true)
        assertEquals(listOf(nouveau), connexions)
    }

    @Test
    fun une_nouvelle_demande_remplace_celle_dont_le_detachement_est_en_attente() {
        bascule.connect(nouveau)
        bascule.connect(troisieme)
        assertEquals(2, detachements.size)
        detachements[0](true)
        assertEquals(emptyList<AgentEndpoint>(), connexions)
        detachements[1](true)
        assertEquals(listOf(troisieme), connexions)
    }

    @Test
    fun l_echec_d_une_demande_remplacee_est_ignore() {
        bascule.connect(nouveau)
        bascule.connect(troisieme)
        detachements[1](true)
        detachements[0](false)
        assertEquals(listOf(troisieme), connexions)
        assertEquals(0, actions.count { it == "échec" })
    }

    @Test
    fun un_retour_a_l_ancienne_adresse_pendant_le_detachement_annule_la_demande_precedente() {
        bascule.connect(nouveau)
        bascule.connect(ancien)
        assertEquals(listOf(ancien), connexions)
        detachements.single()(true)
        assertEquals(listOf(ancien), connexions)
    }
}
