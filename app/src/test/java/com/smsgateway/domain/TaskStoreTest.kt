package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TaskStoreTest {

    private fun tache(
        taskId: String = "t1",
        state: TaskState = TaskState.SENDING,
        reason: String? = null,
        updatedAt: Long = 200,
        sent: ResultEntry? = null,
        delivered: ResultEntry? = null,
        failed: ResultEntry? = null,
    ) = TaskRecord(
        taskId = taskId,
        messageId = "m1",
        maskedTo = "+•••••••••78",
        state = state,
        reason = reason,
        receivedAt = 100,
        updatedAt = updatedAt,
        sent = sent,
        delivered = delivered,
        failed = failed,
    )

    private val enAttente = ResultEntry(at = 150)
    private val acquitte = ResultEntry(at = 150, acked = true)

    // maskNumber

    @Test
    fun un_numero_E164_ne_garde_que_ses_deux_derniers_chiffres() {
        assertEquals("+•••••••••78", maskNumber("+33612345678"))
    }

    @Test
    fun le_masque_vaut_aussi_pour_les_longueurs_limites_8_et_15_chiffres() {
        assertEquals("+" + "•".repeat(6) + "78", maskNumber("+12345678"))
        assertEquals("+" + "•".repeat(13) + "45", maskNumber("+123456789012345"))
    }

    @Test
    fun une_entree_non_E164_est_entierement_masquee() {
        listOf(
            "",
            "0612345678",
            "+1234567",
            "+1234567890123456",
            "+0612345678",
            " +33612345678",
            "+33 6 12 34 56 78",
            "Code secret 424242",
        ).forEach { entree ->
            assertEquals("entrée « $entree »", "•••", maskNumber(entree))
        }
    }

    // withResult

    @Test
    fun un_SENT_passe_la_tache_a_SENT_avec_un_resultat_non_acquitte() {
        val avant = tache()
        assertEquals(
            avant.copy(state = TaskState.SENT, sent = ResultEntry(500, acked = false), updatedAt = 500),
            avant.withResult(SendStatus.SENT, null, 500),
        )
    }

    @Test
    fun un_DELIVERED_passe_la_tache_a_DELIVERED_en_conservant_le_SENT() {
        val avant = tache(state = TaskState.SENT, sent = acquitte)
        assertEquals(
            avant.copy(state = TaskState.DELIVERED, delivered = ResultEntry(500), updatedAt = 500),
            avant.withResult(SendStatus.DELIVERED, null, 500),
        )
    }

    @Test
    fun un_FAILED_passe_la_tache_a_FAILED_avec_son_motif() {
        val avant = tache()
        assertEquals(
            avant.copy(state = TaskState.FAILED, reason = "NO_SERVICE", failed = ResultEntry(500), updatedAt = 500),
            avant.withResult(SendStatus.FAILED, "NO_SERVICE", 500),
        )
    }

    @Test
    fun le_motif_est_ignore_pour_un_resultat_autre_que_FAILED() {
        assertNull(tache().withResult(SendStatus.SENT, "NO_SERVICE", 500)!!.reason)
        assertNull(tache().withResult(SendStatus.DELIVERED, "NO_SERVICE", 500)!!.reason)
    }

    @Test
    fun un_resultat_deja_enregistre_n_apporte_rien_de_nouveau() {
        assertNull(tache(state = TaskState.SENT, sent = enAttente).withResult(SendStatus.SENT, null, 500))
        assertNull(tache(state = TaskState.SENT, sent = acquitte).withResult(SendStatus.SENT, null, 500))
        assertNull(tache(state = TaskState.DELIVERED, delivered = enAttente).withResult(SendStatus.DELIVERED, null, 500))
        assertNull(
            tache(state = TaskState.FAILED, reason = "NO_SERVICE", failed = enAttente)
                .withResult(SendStatus.FAILED, "RADIO_OFF", 500),
        )
    }

    @Test
    fun REQUESTED_n_est_pas_un_resultat_a_enregistrer() {
        assertNull(tache().withResult(SendStatus.REQUESTED, null, 500))
    }

    @Test
    fun un_SENT_arrivant_apres_DELIVERED_est_enregistre_sans_faire_reculer_l_etat() {
        val avant = tache(state = TaskState.DELIVERED, delivered = enAttente)
        assertEquals(
            avant.copy(sent = ResultEntry(500), updatedAt = 500),
            avant.withResult(SendStatus.SENT, null, 500),
        )
    }

    @Test
    fun un_resultat_tardif_sur_une_tache_UNKNOWN_est_accepte() {
        val inconnue = tache(state = TaskState.UNKNOWN)
        assertEquals(TaskState.SENT, inconnue.withResult(SendStatus.SENT, null, 500)?.state)
        assertEquals(TaskState.DELIVERED, inconnue.withResult(SendStatus.DELIVERED, null, 500)?.state)
        val echec = inconnue.withResult(SendStatus.FAILED, "RADIO_OFF", 500)
        assertEquals(TaskState.FAILED, echec?.state)
        assertEquals("RADIO_OFF", echec?.reason)
    }

    // acked

    @Test
    fun un_ack_n_acquitte_que_le_statut_demande_sans_changer_la_date_de_mise_a_jour() {
        val avant = tache(state = TaskState.DELIVERED, sent = enAttente, delivered = enAttente, failed = enAttente)
        assertEquals(avant.copy(sent = acquitte), avant.acked(SendStatus.SENT))
        assertEquals(avant.copy(delivered = acquitte), avant.acked(SendStatus.DELIVERED))
        assertEquals(avant.copy(failed = acquitte), avant.acked(SendStatus.FAILED))
    }

    @Test
    fun un_ack_d_un_resultat_inexistant_ne_change_rien() {
        val avant = tache(state = TaskState.SENT, sent = enAttente)
        assertEquals(avant, avant.acked(SendStatus.DELIVERED))
        assertEquals(avant, avant.acked(SendStatus.FAILED))
        assertEquals(avant, avant.acked(SendStatus.REQUESTED))
    }

    // pendingResults

    @Test
    fun seuls_les_resultats_sans_ack_sont_en_attente() {
        val lignes = listOf(
            tache("a", TaskState.DELIVERED, sent = acquitte, delivered = enAttente),
            tache("b", TaskState.SENT, sent = acquitte),
            tache("c", TaskState.SENDING),
        )
        assertEquals(listOf(PendingResult("a", SendStatus.DELIVERED, null)), pendingResults(lignes))
    }

    @Test
    fun les_resultats_en_attente_suivent_l_ordre_des_taches_puis_SENT_DELIVERED_FAILED() {
        val lignes = listOf(
            tache("z", TaskState.DELIVERED, delivered = ResultEntry(10), sent = ResultEntry(20)),
            tache("a", TaskState.FAILED, reason = "NO_SERVICE", failed = ResultEntry(1), sent = ResultEntry(2)),
        )
        assertEquals(
            listOf(
                PendingResult("z", SendStatus.SENT, null),
                PendingResult("z", SendStatus.DELIVERED, null),
                PendingResult("a", SendStatus.SENT, null),
                PendingResult("a", SendStatus.FAILED, "NO_SERVICE"),
            ),
            pendingResults(lignes),
        )
    }

    @Test
    fun aucune_tache_ne_donne_aucun_resultat_en_attente() {
        assertEquals(emptyList<PendingResult>(), pendingResults(emptyList()))
    }

    // purgeable

    private val vieux = 1_000L
    private val maintenant = vieux + RETENTION_MILLIS + 1

    @Test
    fun la_duree_de_conservation_par_defaut_est_de_7_jours() {
        assertEquals(604_800_000L, RETENTION_MILLIS)
    }

    @Test
    fun les_taches_terminees_et_acquittees_depuis_plus_de_7_jours_sont_purgeables() {
        val lignes = listOf(
            tache("livree", TaskState.DELIVERED, updatedAt = vieux, sent = acquitte, delivered = acquitte),
            tache("echec", TaskState.FAILED, updatedAt = vieux, failed = acquitte),
            tache("inconnue", TaskState.UNKNOWN, updatedAt = vieux),
        )
        assertEquals(listOf("livree", "echec", "inconnue"), purgeable(lignes, maintenant))
    }

    @Test
    fun une_tache_agee_d_exactement_la_duree_de_conservation_est_conservee() {
        val ligne = tache("a", TaskState.DELIVERED, updatedAt = vieux, delivered = acquitte)
        assertEquals(emptyList<String>(), purgeable(listOf(ligne), vieux + RETENTION_MILLIS))
        assertEquals(listOf("a"), purgeable(listOf(ligne), vieux + RETENTION_MILLIS + 1))
    }

    @Test
    fun la_duree_de_conservation_est_ajustable() {
        val ligne = tache("a", TaskState.FAILED, updatedAt = 1_000, failed = acquitte)
        assertEquals(emptyList<String>(), purgeable(listOf(ligne), now = 1_050, retentionMillis = 50))
        assertEquals(listOf("a"), purgeable(listOf(ligne), now = 1_051, retentionMillis = 50))
    }

    @Test
    fun une_tache_non_terminee_n_est_jamais_purgee() {
        val lignes = listOf(
            tache("recue", TaskState.RECEIVED, updatedAt = 0),
            tache("en-cours", TaskState.SENDING, updatedAt = 0),
            tache("envoyee", TaskState.SENT, updatedAt = 0, sent = acquitte),
        )
        assertEquals(emptyList<String>(), purgeable(lignes, Long.MAX_VALUE))
    }

    @Test
    fun une_tache_avec_un_resultat_sans_ack_n_est_jamais_purgee() {
        val lignes = listOf(
            tache("a", TaskState.DELIVERED, updatedAt = 0, sent = enAttente, delivered = acquitte),
            tache("b", TaskState.DELIVERED, updatedAt = 0, sent = acquitte, delivered = enAttente),
            tache("c", TaskState.FAILED, updatedAt = 0, failed = enAttente),
            tache("d", TaskState.UNKNOWN, updatedAt = 0, sent = enAttente),
        )
        assertEquals(emptyList<String>(), purgeable(lignes, Long.MAX_VALUE))
    }

    // Statut UNKNOWN (#35)

    @Test
    fun UNKNOWN_s_enregistre_depuis_une_tache_recue_ou_en_cours_d_envoi_sans_motif() {
        listOf(TaskState.RECEIVED, TaskState.SENDING).forEach { etat ->
            val avant = tache(state = etat)
            assertEquals(
                "état $etat",
                avant.copy(state = TaskState.UNKNOWN, unknown = ResultEntry(500, acked = false), updatedAt = 500),
                avant.withResult(SendStatus.UNKNOWN, "NO_SERVICE", 500),
            )
        }
    }

    @Test
    fun UNKNOWN_n_ecrase_jamais_un_resultat_connu() {
        listOf(
            tache(state = TaskState.SENT, sent = acquitte),
            tache(state = TaskState.DELIVERED, delivered = acquitte),
            tache(state = TaskState.FAILED, failed = acquitte),
            tache(state = TaskState.UNKNOWN).copy(unknown = enAttente),
            tache(state = TaskState.UNKNOWN),
            tache(state = TaskState.SENDING, sent = enAttente),
            tache(state = TaskState.RECEIVED, failed = enAttente),
        ).forEach { ligne ->
            assertNull("$ligne", ligne.withResult(SendStatus.UNKNOWN, null, 500))
        }
    }

    @Test
    fun un_resultat_reel_remplace_UNKNOWN_et_fait_avancer_l_etat() {
        val inconnue = tache(state = TaskState.UNKNOWN).copy(unknown = enAttente)
        listOf(
            SendStatus.SENT to TaskState.SENT,
            SendStatus.DELIVERED to TaskState.DELIVERED,
            SendStatus.FAILED to TaskState.FAILED,
        ).forEach { (statut, etat) ->
            val apres = inconnue.withResult(statut, "RADIO_OFF", 500)!!
            assertEquals(etat, apres.state)
            assertEquals(500L, apres.updatedAt)
            assertEquals(listOf(PendingResult("t1", statut, apres.reason)), pendingResults(listOf(apres)))
        }
    }

    @Test
    fun un_ack_UNKNOWN_acquitte_le_resultat_UNKNOWN_sans_changer_la_date() {
        val avant = tache(state = TaskState.UNKNOWN).copy(unknown = enAttente)
        assertEquals(avant.copy(unknown = acquitte), avant.acked(SendStatus.UNKNOWN))
    }

    @Test
    fun un_ack_UNKNOWN_sans_resultat_UNKNOWN_ne_change_rien() {
        val avant = tache(state = TaskState.SENT, sent = enAttente)
        assertEquals(avant, avant.acked(SendStatus.UNKNOWN))
    }

    @Test
    fun un_UNKNOWN_sans_ack_est_en_attente_sans_motif() {
        val ligne = tache(state = TaskState.UNKNOWN, reason = "NO_SERVICE").copy(unknown = enAttente)
        assertEquals(listOf(PendingResult("t1", SendStatus.UNKNOWN, null)), pendingResults(listOf(ligne)))
    }

    @Test
    fun un_UNKNOWN_acquitte_n_est_plus_en_attente() {
        val ligne = tache(state = TaskState.UNKNOWN).copy(unknown = acquitte)
        assertEquals(emptyList<PendingResult>(), pendingResults(listOf(ligne)))
    }

    @Test
    fun un_UNKNOWN_remplace_par_un_resultat_reel_n_est_plus_emis() {
        val lignes = listOf(
            tache("a", TaskState.SENT, sent = acquitte).copy(unknown = enAttente),
            tache("b", TaskState.DELIVERED, delivered = acquitte).copy(unknown = enAttente),
            tache("c", TaskState.FAILED, failed = acquitte).copy(unknown = enAttente),
        )
        assertEquals(emptyList<PendingResult>(), pendingResults(lignes))
    }

    @Test
    fun un_UNKNOWN_remplace_sans_ack_n_empeche_pas_la_purge() {
        val lignes = listOf(
            tache("b", TaskState.DELIVERED, updatedAt = vieux, delivered = acquitte).copy(unknown = enAttente),
            tache("c", TaskState.FAILED, updatedAt = vieux, failed = acquitte).copy(unknown = enAttente),
        )
        assertEquals(listOf("b", "c"), purgeable(lignes, maintenant))
    }

    @Test
    fun une_tache_UNKNOWN_sans_ack_n_est_jamais_purgee() {
        val ligne = tache(state = TaskState.UNKNOWN, updatedAt = 0).copy(unknown = enAttente)
        assertEquals(emptyList<String>(), purgeable(listOf(ligne), Long.MAX_VALUE))
    }

    @Test
    fun une_tache_UNKNOWN_acquittee_est_purgee_apres_la_duree_de_conservation_seulement() {
        val ligne = tache("a", TaskState.UNKNOWN, updatedAt = vieux).copy(unknown = acquitte)
        assertEquals(emptyList<String>(), purgeable(listOf(ligne), vieux + RETENTION_MILLIS))
        assertEquals(listOf("a"), purgeable(listOf(ligne), maintenant))
    }
}
