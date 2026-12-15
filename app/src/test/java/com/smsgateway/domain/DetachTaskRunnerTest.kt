package com.smsgateway.domain

import com.smsgateway.sms.SmsSender
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Détachement des tâches quand l'adresse du backend change (#37, US-25). */
class DetachTaskRunnerTest {

    private class FakeSender : SmsSender {
        val calls = mutableListOf<Pair<String, String>>()
        val callbacks = mutableListOf<(List<SegmentResult>) -> Unit>()

        override fun segmentCount(text: String) = 1

        override fun send(e164: String, text: String, reference: String?, onUpdate: (List<SegmentResult>) -> Unit) {
            calls += e164 to text
            callbacks += onUpdate
        }

        override fun close() = Unit

        /** Accusé du dernier envoi, ou de l'envoi numéro [envoi]. */
        fun update(segment: SegmentResult, envoi: Int = callbacks.lastIndex) = callbacks[envoi](listOf(segment))
    }

    private val id = "123e4567-e89b-42d3-a456-426614174000"
    private val id2 = "323e4567-e89b-42d3-a456-426614174002"
    private val id3 = "423e4567-e89b-42d3-a456-426614174003"
    private val numero = "+33612345678"
    private val corps = "Code secret 424242"

    private val sender = FakeSender()
    private val sorties = mutableListOf<String>()
    private val logs = mutableListOf<String>()
    private val store = FakeTaskStore()
    private var maintenant = 1_000L
    private var limites = SendLimits(allowedPrefixes = listOf("+33"))
    private val runner = nouveauRunner()

    /** Un nouvel appel sur le même [store] simule un process redémarré. */
    private fun nouveauRunner(envoi: SmsSender = sender) = TaskRunner(
        envoi,
        { PermissionStatus.GRANTED },
        { SimStatus.READY },
        { sorties += it; true },
        store,
        { limites },
        { logs += it },
        { maintenant },
    )

    private fun task(taskId: String = id) =
        """{"v":1,"type":"task","taskId":"$taskId","messageId":"223e4567-e89b-42d3-a456-426614174001",""" +
            """"to":"$numero","body":"$corps"}"""

    private val sent = SegmentResult(sent = true, delivered = false)
    private val livre = SegmentResult(sent = true, delivered = true)
    private val echec = SegmentResult(false, false, FailureReason("NO_SERVICE"))

    /** "taskId type statut" de chaque trame émise. */
    private fun trames() = sorties.map {
        val j = JSONObject(it)
        listOf(j.getString("taskId"), j.getString("type"), j.optString("status")).joinToString(" ").trim()
    }

    private fun panne() = IllegalStateException("DETAIL-SENSIBLE $corps $numero")

    /** La tâche [id] est confiée à SmsManager, sans accusé, puis le backend change. */
    private fun envoiEnCoursPuisDetachement() {
        runner.onFrame(task())
        assertTrue(runner.detach())
        sorties.clear()
        logs.clear()
    }

    @Test
    fun le_detachement_marque_toutes_les_taches_sans_en_supprimer_ni_rien_emettre() {
        runner.onFrame(task(id))
        sender.update(sent)
        runner.onFrame(task(id2))
        sorties.clear()
        assertTrue(runner.detach())
        assertEquals(setOf(id, id2), store.all().map { it.taskId }.toSet())
        assertTrue(store.all().all { it.detached })
        assertTrue(sorties.isEmpty())
        assertEquals(2, sender.calls.size)
    }

    @Test
    fun le_detachement_d_une_base_vide_reussit() {
        assertTrue(runner.detach())
        assertTrue(store.all().isEmpty())
    }

    @Test
    fun apres_detachement_aucun_resultat_SENT_DELIVERED_ou_FAILED_en_attente_n_est_reemis() {
        runner.onFrame(task(id))
        sender.update(sent)
        runner.onFrame(task(id2))
        sender.update(livre)
        runner.onFrame(task(id3))
        sender.update(echec)
        assertTrue(runner.detach())
        sorties.clear()
        runner.onConnected()
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun apres_detachement_une_tache_interrompue_d_un_ancien_processus_n_est_pas_remontee_UNKNOWN() {
        runner.onFrame(task())
        sorties.clear()
        val relance = nouveauRunner(FakeSender())
        assertTrue(relance.detach())
        relance.onConnected()
        relance.onConnected()
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun apres_detachement_un_UNKNOWN_deja_constate_n_est_plus_reemis() {
        runner.onFrame(task())
        val relance = nouveauRunner(FakeSender())
        relance.onConnected()
        assertEquals(TaskState.UNKNOWN, store.find(id)!!.state)
        assertTrue(relance.detach())
        sorties.clear()
        relance.onConnected()
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun un_accuse_en_cours_arrivant_apres_detachement_est_enregistre_mais_jamais_envoye() {
        envoiEnCoursPuisDetachement()
        sender.update(sent)
        assertEquals(TaskState.SENT, store.find(id)!!.state)
        sender.update(livre)
        assertEquals(TaskState.DELIVERED, store.find(id)!!.state)
        assertTrue(store.find(id)!!.detached)
        runner.onConnected()
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun un_echec_arrivant_apres_detachement_est_enregistre_mais_jamais_envoye() {
        envoiEnCoursPuisDetachement()
        sender.update(echec)
        assertEquals(TaskState.FAILED, store.find(id)!!.state)
        assertEquals("NO_SERVICE", store.find(id)!!.reason)
        runner.onConnected()
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun un_accuse_tardif_apres_detachement_est_enregistre_mais_jamais_envoye() {
        runner.onFrame(task())
        val relance = nouveauRunner(FakeSender())
        assertTrue(relance.detach())
        sorties.clear()
        relance.onLateReport(id, 1, livre)
        assertEquals(TaskState.DELIVERED, store.find(id)!!.state)
        assertNotNull(store.find(id)!!.sent)
        relance.onConnected()
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun un_echec_tardif_apres_detachement_est_enregistre_mais_jamais_envoye() {
        runner.onFrame(task())
        val relance = nouveauRunner(FakeSender())
        assertTrue(relance.detach())
        sorties.clear()
        relance.onLateReport(id, 2, echec)
        assertEquals(TaskState.FAILED, store.find(id)!!.state)
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun apres_detachement_un_accuse_n_est_pas_envoye_meme_si_son_ecriture_echoue() {
        envoiEnCoursPuisDetachement()
        store.panneUpdate = { panne() }
        sender.update(sent)
        sender.update(echec)
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun apres_detachement_un_accuse_n_est_pas_envoye_meme_si_la_base_est_illisible() {
        envoiEnCoursPuisDetachement()
        store.panneFind = panne()
        store.panneAll = panne()
        store.panneUpdate = { panne() }
        sender.update(sent)
        sender.update(echec)
        runner.onLateReport(id, 1, sent)
        assertEquals(emptyList<String>(), trames())
        assertFalse(logs.joinToString("\n").contains("DETAIL-SENSIBLE"))
    }

    @Test
    fun une_tache_connue_renvoyee_par_le_nouveau_backend_est_seulement_accusee_sans_second_SMS() {
        runner.onFrame(task())
        sender.update(sent)
        assertTrue(runner.detach())
        sorties.clear()
        runner.onFrame(task())
        runner.onConnected()
        assertEquals(listOf("$id taskAck"), trames())
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun apres_redemarrage_une_tache_detachee_renvoyee_ne_declenche_toujours_aucun_SMS() {
        envoiEnCoursPuisDetachement()
        val nouveauSender = FakeSender()
        val relance = nouveauRunner(nouveauSender)
        relance.onFrame(task())
        relance.onConnected()
        assertEquals(listOf("$id taskAck"), trames())
        assertTrue(nouveauSender.calls.isEmpty())
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun le_detachement_conserve_les_dates_d_envoi_et_les_segments() {
        runner.onFrame(task())
        assertTrue(runner.detach())
        assertEquals(1_000L, store.find(id)!!.sendingAt)
        assertEquals(1, store.find(id)!!.segments)
    }

    @Test
    fun le_debit_consomme_avant_detachement_reste_compte() {
        limites = limites.copy(maxPerMinute = 1)
        envoiEnCoursPuisDetachement()
        runner.onFrame(task(id2))
        assertEquals(1, sender.calls.size)
        assertEquals("AGENT_RATE_LIMIT", store.find(id2)!!.reason)
    }

    @Test
    fun le_quota_quotidien_consomme_avant_detachement_reste_compte() {
        limites = limites.copy(maxPerDay = 1)
        envoiEnCoursPuisDetachement()
        maintenant += 2 * RATE_WINDOW_MILLIS
        runner.onFrame(task(id2))
        assertEquals(1, sender.calls.size)
        assertEquals("AGENT_DAILY_QUOTA", store.find(id2)!!.reason)
    }

    @Test
    fun une_nouvelle_tache_apres_detachement_est_envoyee_et_remontee_normalement() {
        envoiEnCoursPuisDetachement()
        runner.onFrame(task(id2))
        sender.update(sent)
        assertEquals(listOf("$id2 taskAck", "$id2 result SENT"), trames())
        assertFalse(store.find(id2)!!.detached)
        sorties.clear()
        // L'accusé de l'ancienne tâche reste muet à côté de la nouvelle.
        sender.update(sent, envoi = 0)
        runner.onConnected()
        assertEquals(listOf("$id2 result SENT"), trames())
        sorties.clear()
        runner.onFrame("""{"v":1,"type":"ack","taskId":"$id2","status":"SENT"}""")
        runner.onConnected()
        assertEquals(emptyList<String>(), trames())
    }

    @Test
    fun apres_detachement_le_resultat_d_une_nouvelle_tache_part_meme_si_son_ecriture_echoue() {
        envoiEnCoursPuisDetachement()
        runner.onFrame(task(id2))
        sorties.clear()
        store.panneUpdate = { panne() }
        sender.update(sent)
        assertEquals(listOf("$id2 result SENT"), trames())
    }

    @Test
    fun si_la_base_echoue_le_detachement_est_signale_en_echec_sans_detail_sensible() {
        runner.onFrame(task())
        logs.clear()
        store.panneDetach = panne()
        assertFalse(runner.detach())
        assertFalse(store.find(id)!!.detached)
        val journal = logs.joinToString("\n")
        assertTrue(journal.contains("IllegalStateException"))
        assertFalse(journal.contains("DETAIL-SENSIBLE"))
        assertFalse(journal.contains("424242"))
        assertFalse(journal.contains("612345678"))
    }
}
