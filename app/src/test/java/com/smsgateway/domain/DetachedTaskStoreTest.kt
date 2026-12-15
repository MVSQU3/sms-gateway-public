package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** Tâches détachées au changement d'adresse du backend (#37, US-25). */
class DetachedTaskStoreTest {

    private val vieux = 1_000L
    private val maintenant = vieux + RETENTION_MILLIS + 1
    private val enAttente = ResultEntry(at = 150)

    private fun tache(taskId: String, state: TaskState) = TaskRecord(
        taskId = taskId,
        messageId = "m1",
        maskedTo = "+•••••••••78",
        state = state,
        receivedAt = 100,
        updatedAt = vieux,
    )

    private fun terminees() = listOf(
        tache("livree", TaskState.DELIVERED).copy(sent = enAttente, delivered = enAttente),
        tache("echec", TaskState.FAILED).copy(failed = enAttente),
        tache("inconnue", TaskState.UNKNOWN).copy(unknown = enAttente),
    )

    @Test
    fun une_tache_n_est_pas_detachee_par_defaut() {
        assertFalse(tache("a", TaskState.RECEIVED).detached)
    }

    @Test
    fun les_resultats_d_une_tache_detachee_ne_sont_plus_en_attente() {
        val lignes = (terminees() + tache("envoyee", TaskState.SENT).copy(sent = enAttente))
            .map { it.copy(detached = true) }
        assertEquals(emptyList<PendingResult>(), pendingResults(lignes))
    }

    @Test
    fun seules_les_taches_non_detachees_gardent_leurs_resultats_en_attente() {
        val ancienne = tache("ancienne", TaskState.SENT).copy(sent = enAttente, detached = true)
        val nouvelle = tache("nouvelle", TaskState.SENT).copy(sent = enAttente)
        assertEquals(
            listOf(PendingResult("nouvelle", SendStatus.SENT, null)),
            pendingResults(listOf(ancienne, nouvelle)),
        )
    }

    @Test
    fun une_tache_detachee_terminee_et_ancienne_est_purgeable_meme_sans_ack() {
        val lignes = terminees().map { it.copy(detached = true) }
        assertEquals(listOf("livree", "echec", "inconnue"), purgeable(lignes, maintenant))
    }

    @Test
    fun une_tache_detachee_est_conservee_pendant_la_duree_de_conservation() {
        val lignes = terminees().map { it.copy(detached = true) }
        assertEquals(emptyList<String>(), purgeable(lignes, vieux + RETENTION_MILLIS))
    }

    @Test
    fun une_tache_detachee_non_terminee_n_est_jamais_purgee() {
        val lignes = listOf(
            tache("recue", TaskState.RECEIVED),
            tache("en-cours", TaskState.SENDING),
            tache("envoyee", TaskState.SENT).copy(sent = enAttente),
        ).map { it.copy(detached = true) }
        assertEquals(emptyList<String>(), purgeable(lignes, Long.MAX_VALUE))
    }
}
