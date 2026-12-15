package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentEndpointTest {

    // 43 caracteres base64url, y compris '-' et '_'
    private val corps = "Ab0-_".repeat(8) + "xyz"
    private val token = "smsgw_agent_$corps"
    private val url = "ws://192.168.1.10:3000/agent/ws"

    private fun accepte(saisie: String, jeton: String = token): AgentEndpoint {
        val r = parseAgentEndpoint(saisie, jeton)
        assertTrue("refus inattendu pour '$saisie'", r is EndpointResult.Ok)
        return (r as EndpointResult.Ok).endpoint
    }

    private fun refuseUrl(vararg saisies: String) {
        for (s in saisies) {
            assertEquals(s, EndpointResult.Invalid(EndpointError.INVALID_URL), parseAgentEndpoint(s, token))
        }
    }

    private fun refuseToken(vararg jetons: String) {
        for (t in jetons) {
            assertEquals(t, EndpointResult.Invalid(EndpointError.INVALID_TOKEN), parseAgentEndpoint(url, t))
        }
    }

    @Test
    fun une_adresse_et_un_token_valides_sont_acceptes() {
        val e = accepte(url)
        assertEquals(url, e.url)
        assertEquals(token, e.token)
    }

    @Test
    fun le_chemin_agent_ws_est_ajoute_si_le_chemin_est_vide() {
        assertEquals(url, accepte("ws://192.168.1.10:3000").url)
    }

    @Test
    fun le_chemin_racine_est_remplace_par_agent_ws() {
        assertEquals(url, accepte("ws://192.168.1.10:3000/").url)
    }

    @Test
    fun le_port_est_optionnel_et_wss_est_accepte() {
        assertEquals("wss://passerelle.local/agent/ws", accepte("wss://passerelle.local").url)
    }

    @Test
    fun les_ports_limites_sont_acceptes() {
        assertEquals("ws://hote:1/agent/ws", accepte("ws://hote:1").url)
        assertEquals("ws://hote:65535/agent/ws", accepte("ws://hote:65535").url)
    }

    @Test
    fun les_espaces_autour_de_l_adresse_et_du_token_sont_ignores() {
        val e = accepte("  $url \n", " $token\n ")
        assertEquals(url, e.url)
        assertEquals(token, e.token)
    }

    @Test
    fun les_autres_schemas_sont_refuses() {
        refuseUrl("http://hote", "https://hote", "ftp://hote", "hote:3000", "192.168.1.10", "//hote")
    }

    @Test
    fun une_adresse_vide_ou_sans_hote_est_refusee() {
        refuseUrl("", "   ", "ws://", "ws:///agent/ws", "ws://:3000", "ws://ho te")
    }

    @Test
    fun un_port_invalide_est_refuse() {
        refuseUrl("ws://hote:0", "ws://hote:65536", "ws://hote:abc", "ws://hote:-1", "ws://hote:99999999999")
    }

    @Test
    fun les_parametres_et_fragments_sont_refuses() {
        refuseUrl("$url?token=abc", "ws://hote?x=1", "ws://hote?", "$url#a", "ws://hote#")
    }

    @Test
    fun les_identifiants_dans_l_adresse_sont_refuses() {
        refuseUrl("ws://user@hote", "ws://user:secret@hote/agent/ws", "ws://@hote")
    }

    @Test
    fun les_autres_chemins_sont_refuses() {
        refuseUrl("ws://hote/agent", "ws://hote/agent/ws/", "ws://hote/agent/ws/x", "ws://hote/api/v1", "ws://hote//")
    }

    @Test
    fun un_token_sans_le_bon_prefixe_est_refuse() {
        refuseToken("", "   ", corps, "smsgw_$corps", "SMSGW_AGENT_$corps")
    }

    @Test
    fun un_token_de_mauvaise_longueur_est_refuse() {
        refuseToken("smsgw_agent_", "smsgw_agent_${corps.dropLast(1)}", "${token}A")
    }

    @Test
    fun un_token_avec_des_caracteres_interdits_est_refuse() {
        listOf("+", "/", "=", " ", "\n", "é").forEach {
            refuseToken("smsgw_agent_" + corps.dropLast(2) + it + "z")
        }
    }

    @Test
    fun l_affichage_de_la_configuration_ne_revele_jamais_le_token() {
        val texte = accepte(url).toString()
        assertFalse(texte.contains(token))
        assertFalse(texte.contains(corps))
        val resultat = parseAgentEndpoint(url, token).toString()
        assertFalse(resultat.contains(corps))
    }
}
