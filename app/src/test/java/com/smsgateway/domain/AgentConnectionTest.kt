package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentConnectionTest {

    private class FakeSocket(
        val url: String,
        val token: String,
        val listener: AgentSocketListener,
    ) : AgentSocket {
        val sent = mutableListOf<String>()
        var closed = false
        var sendResult = true

        /** Simule un adaptateur qui notifie la fermeture pendant close(). */
        var notifyOnClose = false

        override fun send(text: String): Boolean {
            sent += text
            return sendResult
        }

        override fun close() {
            if (closed) return
            closed = true
            if (notifyOnClose) listener.onClosed(1000)
        }
    }

    private class FakeTransport : AgentTransport {
        val sockets = mutableListOf<FakeSocket>()
        val last get() = sockets.last()

        override fun connect(url: String, token: String, listener: AgentSocketListener): AgentSocket =
            FakeSocket(url, token, listener).also { sockets += it }
    }

    /** Horloge virtuelle : les actions ne s'executent que par advance(). */
    private class FakeScheduler : Scheduler {
        private class Task(val at: Long, val action: () -> Unit)

        private val tasks = mutableListOf<Task>()
        private var now = 0L
        val pending get() = tasks.size

        override fun schedule(delayMillis: Long, action: () -> Unit): Cancellable {
            val task = Task(now + delayMillis, action)
            tasks += task
            return Cancellable { tasks.remove(task) }
        }

        fun advance(millis: Long) {
            val end = now + millis
            while (true) {
                val task = tasks.filter { it.at <= end }.minByOrNull { it.at } ?: break
                tasks.remove(task)
                now = task.at
                task.action()
            }
            now = end
        }
    }

    private val heartbeat = """{"v":1,"type":"heartbeat"}"""
    private val corps = "Ab0-_".repeat(8) + "xyz"
    private val endpoint = AgentEndpoint("ws://hote:3000/agent/ws", "smsgw_agent_$corps")

    private val transport = FakeTransport()
    private val scheduler = FakeScheduler()
    private val logs = mutableListOf<String>()
    private val connection = AgentConnection(transport, scheduler, log = { logs += it })

    private fun ouvrir(): FakeSocket {
        connection.start(endpoint)
        return transport.last.also { it.listener.onOpen() }
    }

    private fun assertReconnexionApres(delai: Long) {
        assertEquals(AgentState.Reconnecting(delai), connection.state)
        val avant = transport.sockets.size
        scheduler.advance(delai - 1)
        assertEquals(avant, transport.sockets.size)
        scheduler.advance(1)
        assertEquals(avant + 1, transport.sockets.size)
        assertEquals(AgentState.Connecting, connection.state)
    }

    /** Pour les cas en boucle : le delai depend des tentatives precedentes. */
    private fun assertReconnexion() {
        val etat = connection.state
        assertTrue("reconnexion attendue, etat : $etat", etat is AgentState.Reconnecting)
        assertReconnexionApres((etat as AgentState.Reconnecting).delayMillis)
    }

    private fun assertArretDefinitif(raison: StopReason) {
        assertEquals(AgentState.Refused(raison), connection.state)
        val connexions = transport.sockets.size
        val envois = transport.last.sent.size
        assertEquals(0, scheduler.pending)
        scheduler.advance(600_000)
        assertEquals(connexions, transport.sockets.size)
        assertEquals(envois, transport.last.sent.size)
        assertEquals(AgentState.Refused(raison), connection.state)
    }

    // Connexion et heartbeat

    @Test
    fun la_passerelle_est_arretee_avant_le_demarrage() {
        assertEquals(AgentState.Stopped, connection.state)
        assertEquals(0, transport.sockets.size)
    }

    @Test
    fun le_demarrage_ouvre_une_connexion_avec_l_adresse_et_le_token() {
        connection.start(endpoint)
        assertEquals(AgentState.Connecting, connection.state)
        assertEquals(1, transport.sockets.size)
        assertEquals(endpoint.url, transport.last.url)
        assertEquals(endpoint.token, transport.last.token)
        assertFalse(transport.last.url.contains(corps))
    }

    @Test
    fun l_ouverture_passe_a_l_etat_connecte_sans_heartbeat_immediat() {
        val socket = ouvrir()
        assertEquals(AgentState.Connected, connection.state)
        assertEquals(emptyList<String>(), socket.sent)
    }

    @Test
    fun un_heartbeat_est_envoye_toutes_les_trente_secondes() {
        val socket = ouvrir()
        scheduler.advance(29_999)
        assertEquals(emptyList<String>(), socket.sent)
        scheduler.advance(1)
        assertEquals(listOf(heartbeat), socket.sent)
        scheduler.advance(60_000)
        assertEquals(listOf(heartbeat, heartbeat, heartbeat), socket.sent)
    }

    @Test
    fun l_intervalle_de_heartbeat_est_configurable() {
        val c = AgentConnection(transport, scheduler, heartbeatMillis = 5_000)
        c.start(endpoint)
        transport.last.listener.onOpen()
        scheduler.advance(10_000)
        assertEquals(listOf(heartbeat, heartbeat), transport.last.sent)
    }

    @Test
    fun aucun_heartbeat_avant_l_ouverture() {
        connection.start(endpoint)
        scheduler.advance(120_000)
        assertEquals(emptyList<String>(), transport.last.sent)
    }

    @Test
    fun chaque_changement_d_etat_est_signale() {
        val etats = mutableListOf<AgentState>()
        connection.onState = { etats += it }
        val socket = ouvrir()
        socket.listener.onClosed(1006)
        scheduler.advance(1_000)
        connection.stop()
        assertEquals(
            listOf(
                AgentState.Connecting,
                AgentState.Connected,
                AgentState.Reconnecting(1_000),
                AgentState.Connecting,
                AgentState.Stopped,
            ),
            etats,
        )
    }

    // Reconnexion

    @Test
    fun une_fermeture_ordinaire_provoque_une_reconnexion() {
        for (code in listOf(1000, 1006, 1008, 4002, 4999)) {
            val socket = ouvrir()
            socket.listener.onClosed(code)
            assertReconnexion()
            connection.stop()
        }
    }

    @Test
    fun un_echec_de_connexion_provoque_une_reconnexion() {
        for (statut in listOf(null, 403, 500, 503)) {
            connection.start(endpoint)
            transport.last.listener.onFailure(statut)
            assertReconnexion()
            connection.stop()
        }
    }

    @Test
    fun les_echecs_successifs_allongent_le_delai_jusqu_au_plafond() {
        connection.start(endpoint)
        for (delai in listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 32_000L, 60_000L, 60_000L)) {
            transport.last.listener.onFailure(null)
            assertReconnexionApres(delai)
        }
    }

    @Test
    fun le_backoff_fourni_est_utilise() {
        val c = AgentConnection(transport, scheduler, ReconnectBackoff(baseMillis = 200, maxMillis = 300))
        c.start(endpoint)
        transport.last.listener.onFailure(null)
        assertEquals(AgentState.Reconnecting(200), c.state)
        scheduler.advance(200)
        transport.last.listener.onFailure(null)
        assertEquals(AgentState.Reconnecting(300), c.state)
    }

    @Test
    fun la_reconnexion_reussie_reprend_le_heartbeat_sur_la_nouvelle_connexion_seulement() {
        val ancienne = ouvrir()
        ancienne.listener.onClosed(1006)
        scheduler.advance(1_000)
        val nouvelle = transport.last
        nouvelle.listener.onOpen()
        assertEquals(AgentState.Connected, connection.state)
        scheduler.advance(30_000)
        assertEquals(emptyList<String>(), ancienne.sent)
        assertEquals(listOf(heartbeat), nouvelle.sent)
    }

    @Test
    fun aucun_heartbeat_pendant_l_attente_de_reconnexion() {
        val socket = ouvrir()
        socket.listener.onClosed(1006)
        scheduler.advance(120_000)
        assertEquals(emptyList<String>(), socket.sent)
        assertEquals(emptyList<String>(), transport.last.sent)
    }

    @Test
    fun une_ouverture_suivie_d_une_fermeture_immediate_ne_remet_pas_le_delai_a_zero() {
        ouvrir().listener.onClosed(1006)
        assertReconnexionApres(1_000)
        transport.last.listener.onOpen()
        transport.last.listener.onClosed(1006)
        assertReconnexionApres(2_000)
        transport.last.listener.onOpen()
        scheduler.advance(29_999)
        transport.last.listener.onClosed(1006)
        assertReconnexionApres(4_000)
    }

    @Test
    fun le_delai_repart_de_zero_apres_un_premier_heartbeat() {
        connection.start(endpoint)
        transport.last.listener.onFailure(null)
        assertReconnexionApres(1_000)
        transport.last.listener.onFailure(null)
        assertReconnexionApres(2_000)
        transport.last.listener.onOpen()
        scheduler.advance(30_000)
        transport.last.listener.onClosed(1006)
        assertReconnexionApres(1_000)
    }

    @Test
    fun un_envoi_de_heartbeat_impossible_ferme_la_connexion_et_reconnecte() {
        val socket = ouvrir()
        socket.sendResult = false
        scheduler.advance(30_000)
        assertTrue(socket.closed)
        assertReconnexionApres(1_000)
        assertEquals(1, socket.sent.size)
    }

    @Test
    fun la_fermeture_notifiee_apres_un_envoi_impossible_ne_double_pas_la_reconnexion() {
        val socket = ouvrir()
        socket.sendResult = false
        socket.notifyOnClose = true
        scheduler.advance(30_000)
        socket.listener.onClosed(1006)
        assertReconnexionApres(1_000)
        scheduler.advance(120_000)
        assertEquals(2, transport.sockets.size)
    }

    // Refus definitifs

    @Test
    fun une_connexion_remplacee_n_est_pas_retentee() {
        ouvrir().listener.onClosed(4001)
        assertArretDefinitif(StopReason.REPLACED)
    }

    @Test
    fun un_token_revoque_n_est_pas_retente() {
        ouvrir().listener.onClosed(4003)
        assertArretDefinitif(StopReason.REVOKED)
    }

    @Test
    fun un_token_refuse_a_la_connexion_n_est_pas_retente() {
        connection.start(endpoint)
        transport.last.listener.onFailure(401)
        assertArretDefinitif(StopReason.UNAUTHORIZED)
    }

    @Test
    fun un_redemarrage_apres_un_refus_relance_la_connexion() {
        connection.start(endpoint)
        transport.last.listener.onFailure(401)
        connection.start(endpoint)
        assertEquals(AgentState.Connecting, connection.state)
        assertEquals(2, transport.sockets.size)
        transport.last.listener.onOpen()
        assertEquals(AgentState.Connected, connection.state)
    }

    // Arret, redemarrage et evenements tardifs

    @Test
    fun l_arret_ferme_la_connexion_et_annule_le_heartbeat() {
        val socket = ouvrir()
        connection.stop()
        assertEquals(AgentState.Stopped, connection.state)
        assertTrue(socket.closed)
        assertEquals(0, scheduler.pending)
        scheduler.advance(600_000)
        assertEquals(emptyList<String>(), socket.sent)
        assertEquals(1, transport.sockets.size)
    }

    @Test
    fun l_arret_annule_la_reconnexion_prevue() {
        ouvrir().listener.onClosed(1006)
        connection.stop()
        assertEquals(0, scheduler.pending)
        scheduler.advance(600_000)
        assertEquals(1, transport.sockets.size)
        assertEquals(AgentState.Stopped, connection.state)
    }

    @Test
    fun les_evenements_tardifs_apres_l_arret_sont_ignores() {
        connection.start(endpoint)
        val socket = transport.last
        socket.notifyOnClose = true
        connection.stop()
        socket.listener.onOpen()
        socket.listener.onClosed(4003)
        socket.listener.onFailure(401)
        socket.listener.onFailure(null)
        socket.listener.onMessage("x")
        assertEquals(AgentState.Stopped, connection.state)
        assertEquals(0, scheduler.pending)
        assertEquals(1, transport.sockets.size)
    }

    @Test
    fun un_echec_suivi_d_une_fermeture_de_la_meme_connexion_ne_compte_qu_une_fois() {
        connection.start(endpoint)
        val socket = transport.last
        socket.listener.onFailure(null)
        socket.listener.onClosed(1006)
        socket.listener.onClosed(4001)
        assertReconnexionApres(1_000)
        transport.last.listener.onFailure(null)
        assertReconnexionApres(2_000)
        assertEquals(3, transport.sockets.size)
    }

    @Test
    fun les_evenements_d_une_ancienne_connexion_sont_ignores() {
        val ancienne = ouvrir()
        ancienne.listener.onClosed(1006)
        scheduler.advance(1_000)
        val nouvelle = transport.last
        ancienne.listener.onOpen()
        assertEquals(AgentState.Connecting, connection.state)
        nouvelle.listener.onOpen()
        ancienne.listener.onClosed(4001)
        ancienne.listener.onFailure(401)
        ancienne.listener.onFailure(null)
        assertEquals(AgentState.Connected, connection.state)
        scheduler.advance(30_000)
        assertEquals(listOf(heartbeat), nouvelle.sent)
        assertEquals(2, transport.sockets.size)
    }

    @Test
    fun un_nouveau_demarrage_remplace_la_connexion_en_cours() {
        val ancienne = ouvrir()
        ancienne.notifyOnClose = true
        val autre = AgentEndpoint("ws://autre/agent/ws", endpoint.token)
        connection.start(autre)
        assertTrue(ancienne.closed)
        assertEquals(2, transport.sockets.size)
        assertEquals(autre.url, transport.last.url)
        assertEquals(AgentState.Connecting, connection.state)
        scheduler.advance(120_000)
        assertEquals(emptyList<String>(), ancienne.sent)
        assertEquals(2, transport.sockets.size)
    }

    @Test
    fun un_nouveau_demarrage_remet_le_delai_a_zero_et_annule_l_attente() {
        connection.start(endpoint)
        transport.last.listener.onFailure(null)
        assertReconnexionApres(1_000)
        transport.last.listener.onFailure(null)
        connection.start(endpoint)
        assertEquals(3, transport.sockets.size)
        scheduler.advance(120_000)
        assertEquals(3, transport.sockets.size)
        transport.last.listener.onFailure(null)
        assertReconnexionApres(1_000)
    }

    // Messages recus et journal

    @Test
    fun un_message_recu_est_ignore_et_rien_n_en_est_journalise() {
        val socket = ouvrir()
        val avant = logs.size
        socket.listener.onMessage(
            """{"v":1,"type":"task","taskId":"t1","to":"+33600000000","body":"code secret 424242"}""",
        )
        socket.listener.onMessage("pas du JSON 987654")
        assertEquals(AgentState.Connected, connection.state)
        assertEquals(emptyList<String>(), socket.sent)
        assertFalse(socket.closed)
        val nouveaux = logs.drop(avant).joinToString("\n")
        listOf("424242", "code secret", "+33600000000", "987654").forEach {
            assertFalse(it, nouveaux.contains(it))
        }
    }

    @Test
    fun chaque_changement_d_etat_est_journalise_sans_le_token() {
        fun journalise(action: () -> Unit) {
            val avant = logs.size
            action()
            assertTrue("changement d'etat non journalise", logs.size > avant)
        }
        journalise { connection.start(endpoint) }
        journalise { transport.last.listener.onOpen() }
        journalise { transport.last.listener.onClosed(1006) }
        journalise { scheduler.advance(1_000) }
        journalise { transport.last.listener.onFailure(500) }
        journalise { connection.stop() }
        journalise { connection.start(endpoint) }
        journalise { transport.last.listener.onFailure(401) }
        assertFalse(logs.any { it.contains(corps) })
    }

    @Test
    fun une_trame_recue_sur_la_socket_courante_est_transmise_a_onFrame() {
        val recues = mutableListOf<String>()
        connection.onFrame = { recues += it }
        val socket = ouvrir()
        socket.listener.onMessage("""{"v":1,"type":"ack"}""")
        assertEquals(listOf("""{"v":1,"type":"ack"}"""), recues)
    }

    @Test
    fun une_trame_d_une_ancienne_socket_est_ignoree() {
        val recues = mutableListOf<String>()
        connection.onFrame = { recues += it }
        val ancienne = ouvrir()
        ancienne.listener.onClosed(1006)
        scheduler.advance(60_000)
        ancienne.listener.onMessage("vieille trame")
        assertTrue(recues.isEmpty())
        transport.last.listener.onMessage("nouvelle trame")
        assertEquals(listOf("nouvelle trame"), recues)
    }

    @Test
    fun onOpened_est_appele_a_chaque_ouverture_de_la_socket_courante_y_compris_apres_reconnexion() {
        var ouvertures = 0
        connection.onOpened = { ouvertures++ }
        val premiere = ouvrir()
        assertEquals(1, ouvertures)
        premiere.listener.onClosed(1006)
        scheduler.advance(60_000)
        transport.last.listener.onOpen()
        assertEquals(2, ouvertures)
        premiere.listener.onOpen()
        assertEquals(2, ouvertures)
    }
}
