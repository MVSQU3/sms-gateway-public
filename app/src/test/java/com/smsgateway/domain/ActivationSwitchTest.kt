package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Activation et changement de backend (#38) : la reprise au démarrage ne contredit jamais l'utilisateur. */
class ActivationSwitchTest {

    private val token = "smsgw_agent_" + "a".repeat(43)
    private val ancien = AgentEndpoint("ws://ancien:3000/agent/ws", token)
    private val nouveau = AgentEndpoint("ws://nouveau:3000/agent/ws", token)

    private val memoire = object : ActivationStore {
        override var agentEnabled = false
        override var startFailed = false
    }
    private var adresseEnregistree = ancien.url
    private val actions = mutableListOf<String>()
    private val detachements = mutableListOf<(Boolean) -> Unit>()

    private val activation = AgentActivation(
        store = memoire,
        startService = { true },
        startConnection = { actions += "connexion ${it.url}" },
        stopConnection = { actions += "arrêt" },
        log = {},
    )
    private val bascule = activation.userConnections(
        savedUrl = { adresseEnregistree },
        detach = { detachements += it },
        save = { adresseEnregistree = it.url },
        onFailure = { actions += "échec" },
    )

    @Test
    fun connecter_enregistre_puis_active_puis_connecte() {
        bascule.connect(ancien)
        assertTrue(memoire.agentEnabled)
        assertEquals(listOf("connexion ${ancien.url}"), actions)
    }

    @Test
    fun un_changement_d_adresse_echoue_n_active_pas_un_agent_arrete() {
        bascule.connect(nouveau)
        detachements.single()(false)
        assertFalse(memoire.agentEnabled)
        assertEquals(listOf("arrêt", "échec"), actions)
    }

    @Test
    fun un_changement_d_adresse_echoue_desactive_la_reprise_vers_l_ancien_backend() {
        memoire.agentEnabled = true
        bascule.connect(nouveau)
        detachements.single()(false)
        assertFalse(memoire.agentEnabled)
    }

    @Test
    fun pendant_le_detachement_aucune_reprise_vers_l_ancien_backend_n_est_possible() {
        memoire.agentEnabled = true
        bascule.connect(nouveau)
        assertFalse(memoire.agentEnabled)
    }

    @Test
    fun un_changement_d_adresse_reussi_active_l_agent_sur_le_nouveau_backend() {
        bascule.connect(nouveau)
        detachements.single()(true)
        assertTrue(memoire.agentEnabled)
        assertEquals(nouveau.url, adresseEnregistree)
        assertEquals(listOf("arrêt", "connexion ${nouveau.url}"), actions)
    }

    @Test
    fun deconnecter_reste_possible_tant_que_l_agent_est_actif_ou_a_reprendre() {
        assertFalse(canDisconnect(AgentState.Stopped, agentEnabled = false))
        assertTrue(canDisconnect(AgentState.Stopped, agentEnabled = true))
        assertTrue(canDisconnect(AgentState.Connected, agentEnabled = false))
    }
}
