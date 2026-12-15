package com.smsgateway.domain

import com.smsgateway.sms.SmsSender
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID

class TaskRunnerTest {

    private class FakeSender : SmsSender {
        val calls = mutableListOf<Pair<String, String>>()
        val references = mutableListOf<String?>()
        var callback: ((List<SegmentResult>) -> Unit)? = null
        var auMomentDeLEnvoi: () -> Unit = {}
        var segments = 1
        val textesComptes = mutableListOf<String>()

        override fun segmentCount(text: String): Int {
            textesComptes += text
            return segments
        }

        override fun send(e164: String, text: String, reference: String?, onUpdate: (List<SegmentResult>) -> Unit) {
            auMomentDeLEnvoi()
            calls += e164 to text
            references += reference
            callback = onUpdate
        }

        override fun close() = Unit

        fun update(vararg segments: SegmentResult) = callback!!.invoke(segments.toList())
    }

    private val id = "123e4567-e89b-42d3-a456-426614174000"
    private val id2 = "323e4567-e89b-42d3-a456-426614174002"
    private val numero = "+33612345678"
    private val corps = "Code secret 424242"

    private val sender = FakeSender()
    private val sorties = mutableListOf<String>()
    private val logs = mutableListOf<String>()
    private var connecte = true
    private var permission = PermissionStatus.GRANTED
    private var sim = SimStatus.READY
    private val messageUuid = "223e4567-e89b-42d3-a456-426614174001"
    private val store = FakeTaskStore()
    private var maintenant = 1_000L
    private var surTrame: () -> Unit = {}

    // Permissif pour les numéros des tests : seul l'indicatif +33 est requis.
    private var limites = SendLimits(allowedPrefixes = listOf("+33"))
    private val runner = nouveauRunner()

    /** Un nouvel appel sur le même [store] simule un process redémarré. */
    private fun nouveauRunner(envoi: SmsSender = sender) = TaskRunner(
        envoi,
        { permission },
        { sim },
        { text ->
            surTrame()
            if (connecte) sorties += text
            connecte
        },
        store,
        { limites },
        { logs += it },
        { maintenant },
    )

    private fun task(taskId: String = id, to: String = numero, body: String = corps, messageId: String = messageUuid) =
        """{"v":1,"type":"task","taskId":"$taskId","messageId":"$messageId","to":"$to","body":"$body"}"""

    private fun ack(taskId: String, status: String) = """{"v":1,"type":"ack","taskId":"$taskId","status":"$status"}"""

    private val sent = SegmentResult(sent = true, delivered = false)
    private val livre = SegmentResult(sent = true, delivered = true)
    private fun echec(code: String) = SegmentResult(false, false, FailureReason(code))

    private fun types() = sorties.map { JSONObject(it).getString("type") }

    /** Resume "type:statut:motif" de chaque trame emise. */
    private fun resume() = sorties.map {
        val j = JSONObject(it)
        listOf(j.getString("type"), j.optString("status"), j.optString("reason")).joinToString(":")
    }

    @Test
    fun une_tache_valide_envoie_taskAck_puis_appelle_le_sender_une_fois() {
        runner.onFrame(task())
        assertEquals(listOf("taskAck"), types())
        assertEquals(id, JSONObject(sorties[0]).getString("taskId"))
        assertEquals(listOf(numero to corps), sender.calls)
    }

    @Test
    fun les_statuts_SENT_puis_DELIVERED_sont_remontes_en_result() {
        runner.onFrame(task())
        sender.update(sent)
        sender.update(livre)
        assertEquals(listOf("taskAck::", "result:SENT:", "result:DELIVERED:"), resume())
        assertEquals(id, JSONObject(sorties[1]).getString("taskId"))
    }

    @Test
    fun un_statut_repete_n_est_emis_qu_une_fois_et_REQUESTED_n_emet_rien() {
        runner.onFrame(task())
        sender.update(SegmentResult(sent = false, delivered = false))
        assertEquals(listOf("taskAck::"), resume())
        sender.update(sent)
        sender.update(sent)
        sender.update(livre)
        sender.update(livre)
        assertEquals(listOf("taskAck::", "result:SENT:", "result:DELIVERED:"), resume())
    }

    @Test
    fun un_echec_du_sender_est_remonte_en_FAILED_avec_son_motif() {
        runner.onFrame(task())
        sender.update(echec("NO_SERVICE"))
        assertEquals(listOf("taskAck::", "result:FAILED:NO_SERVICE"), resume())
    }

    private fun motifPour(code: String): String {
        sorties.clear()
        val s = FakeSender()
        val r = TaskRunner(s, { permission }, { sim }, { sorties += it; true }, FakeTaskStore(), { limites })
        r.onFrame(task(taskId = UUID.randomUUID().toString()))
        s.update(echec(code))
        return resume().last()
    }

    @Test
    fun un_code_hors_liste_devient_UNKNOWN() {
        listOf("SEND_EXCEPTION", "NO_SMS_MANAGER", "UNKNOWN_5", "MULTIPART_UNSUPPORTED").forEach { code ->
            assertEquals(code, "result:FAILED:UNKNOWN", motifPour(code))
        }
    }

    @Test
    fun les_codes_de_la_liste_sont_conserves() {
        listOf("GENERIC_FAILURE", "RADIO_OFF", "NULL_PDU", "NO_SERVICE").forEach { code ->
            assertEquals(code, "result:FAILED:$code", motifPour(code))
        }
    }

    @Test
    fun un_numero_non_E164_est_rejete_sans_appeler_le_sender() {
        runner.onFrame(task(to = "0612345678"))
        assertTrue(sender.calls.isEmpty())
        assertTrue(resume().contains("result:FAILED:INVALID_NUMBER"))
    }

    @Test
    fun un_message_vide_est_rejete_sans_appeler_le_sender() {
        runner.onFrame(task(body = ""))
        assertTrue(sender.calls.isEmpty())
        assertTrue(resume().contains("result:FAILED:EMPTY_MESSAGE"))
    }

    @Test
    fun une_permission_refusee_est_rejetee_sans_appeler_le_sender() {
        permission = PermissionStatus.DENIED
        runner.onFrame(task())
        assertTrue(sender.calls.isEmpty())
        assertTrue(resume().contains("result:FAILED:PERMISSION_DENIED"))
    }

    @Test
    fun une_sim_absente_est_rejetee_sans_appeler_le_sender() {
        sim = SimStatus.ABSENT
        runner.onFrame(task())
        assertTrue(sender.calls.isEmpty())
        assertTrue(resume().contains("result:FAILED:SIM_ABSENT"))
    }

    @Test
    fun un_message_de_plus_de_1600_caracteres_est_rejete_sans_appeler_le_sender() {
        runner.onFrame(task(body = "a".repeat(1601)))
        assertTrue(sender.calls.isEmpty())
        assertTrue(resume().contains("result:FAILED:GENERIC_FAILURE"))
    }

    @Test
    fun un_message_de_1600_caracteres_est_envoye() {
        runner.onFrame(task(body = "a".repeat(1600)))
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun un_taskId_en_majuscules_est_la_meme_tache_qu_en_minuscules() {
        runner.onFrame(task(taskId = id))
        runner.onFrame(task(taskId = id.uppercase()))
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun une_tache_recue_deux_fois_n_est_executee_qu_une_fois() {
        runner.onFrame(task())
        runner.onFrame(task())
        assertEquals(1, sender.calls.size)
        sender.update(livre)
        runner.onFrame(task())
        assertEquals(1, sender.calls.size)
        assertEquals(1, resume().count { it == "result:DELIVERED:" })
    }

    @Test
    fun une_tache_rejetee_recue_deux_fois_n_emet_pas_deux_fois_le_rejet() {
        runner.onFrame(task(to = "0612345678"))
        runner.onFrame(task(to = "0612345678"))
        assertEquals(1, resume().count { it == "result:FAILED:INVALID_NUMBER" })
    }

    @Test
    fun une_trame_invalide_ou_inconnue_ne_declenche_aucun_envoi() {
        runner.onFrame("{casse")
        runner.onFrame("""{"v":2,"type":"task"}""")
        runner.onFrame("""{"v":1,"type":"inconnu"}""")
        runner.onFrame(task("pas-un-uuid"))
        assertTrue(sender.calls.isEmpty())
        assertTrue(sorties.isEmpty())
    }

    @Test
    fun un_resultat_non_envoye_est_reemis_a_la_connexion_dans_l_ordre() {
        runner.onFrame(task())
        connecte = false
        sender.update(sent)
        sender.update(livre)
        assertEquals(listOf("taskAck::"), resume())
        connecte = true
        runner.onConnected()
        assertEquals(listOf("taskAck::", "result:SENT:", "result:DELIVERED:"), resume())
    }

    @Test
    fun un_ack_correspondant_retire_le_resultat_en_attente() {
        runner.onFrame(task())
        connecte = false
        sender.update(sent)
        sender.update(livre)
        runner.onFrame(ack(id, "SENT"))
        connecte = true
        runner.onConnected()
        assertEquals(listOf("taskAck::", "result:DELIVERED:"), resume())
        runner.onFrame(ack(id, "DELIVERED"))
        sorties.clear()
        runner.onConnected()
        assertTrue(sorties.isEmpty())
    }

    @Test
    fun un_ack_d_un_autre_statut_ou_taskId_ne_retire_rien() {
        runner.onFrame(task())
        connecte = false
        sender.update(sent)
        runner.onFrame(ack(id, "DELIVERED"))
        runner.onFrame(ack(id2, "SENT"))
        connecte = true
        sorties.clear()
        runner.onConnected()
        assertEquals(listOf("result:SENT:"), resume())
    }

    @Test
    fun un_resultat_emis_sans_ack_est_reemis_a_la_reconnexion() {
        runner.onFrame(task())
        sender.update(sent)
        sorties.clear()
        runner.onConnected()
        assertEquals(listOf("result:SENT:"), resume())
    }

    @Test
    fun les_logs_ne_contiennent_ni_le_message_ni_le_numero() {
        runner.onFrame(task())
        sender.update(sent)
        sender.update(livre)
        runner.onFrame(task())
        runner.onFrame(task(taskId = id2, to = "0612345678"))
        sim = SimStatus.ABSENT
        runner.onFrame(task(taskId = UUID.randomUUID().toString()))
        runner.onFrame(ack(id, "SENT"))
        runner.onConnected()
        val tout = logs.joinToString("\n")
        assertFalse(tout.contains("424242"))
        assertFalse(tout.contains("Code secret"))
        assertFalse(tout.contains("612345678"))
    }

    // Persistance des tâches (#34, ADR 0012)

    @Test
    fun la_tache_est_enregistree_en_RECEIVED_avant_l_emission_du_taskAck() {
        var vue: TaskRecord? = null
        var premiere = true
        surTrame = {
            if (premiere) vue = store.find(id)
            premiere = false
        }
        runner.onFrame(task())
        assertEquals(
            TaskRecord(
                taskId = id,
                messageId = messageUuid,
                maskedTo = "+•••••••••78",
                state = TaskState.RECEIVED,
                receivedAt = 1_000,
                updatedAt = 1_000,
            ),
            vue,
        )
    }

    @Test
    fun la_tache_est_a_l_etat_SENDING_au_moment_de_l_appel_au_sender() {
        var etat: TaskState? = null
        sender.auMomentDeLEnvoi = { etat = store.find(id)?.state }
        runner.onFrame(task())
        assertEquals(TaskState.SENDING, etat)
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun les_resultats_et_leurs_ack_sont_persistes() {
        runner.onFrame(task())
        maintenant = 2_000
        sender.update(sent)
        maintenant = 3_000
        sender.update(livre)
        val ligne = store.find(id)!!
        assertEquals(TaskState.DELIVERED, ligne.state)
        assertEquals(ResultEntry(2_000, acked = false), ligne.sent)
        assertEquals(ResultEntry(3_000, acked = false), ligne.delivered)
        assertEquals(1_000L, ligne.receivedAt)
        assertEquals(3_000L, ligne.updatedAt)

        runner.onFrame(ack(id, "SENT"))
        assertEquals(ResultEntry(2_000, acked = true), store.find(id)!!.sent)
        assertEquals(ResultEntry(3_000, acked = false), store.find(id)!!.delivered)
    }

    @Test
    fun une_tache_deja_connue_est_seulement_reaccusee() {
        runner.onFrame(task())
        sender.update(sent)
        sorties.clear()
        runner.onFrame(task())
        assertEquals(listOf("taskAck::"), resume())
        assertEquals(id, JSONObject(sorties[0]).getString("taskId"))
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun apres_redemarrage_la_meme_tache_n_est_pas_renvoyee() {
        runner.onFrame(task())
        sorties.clear()
        val nouveauSender = FakeSender()
        nouveauRunner(nouveauSender).onFrame(task(taskId = id.uppercase()))
        assertTrue(nouveauSender.calls.isEmpty())
        assertEquals(listOf("taskAck::"), resume())
    }

    @Test
    fun une_tache_connue_dans_n_importe_quel_etat_n_est_jamais_renvoyee_apres_redemarrage() {
        TaskState.values().forEach { etat ->
            val taskId = UUID.randomUUID().toString()
            val ligne = TaskRecord(
                taskId = taskId,
                messageId = messageUuid,
                maskedTo = "+•••••••••78",
                state = etat,
                receivedAt = 500,
                updatedAt = 600,
            )
            store.insertIfAbsent(ligne)
            sorties.clear()
            val nouveauSender = FakeSender()
            nouveauRunner(nouveauSender).onFrame(task(taskId = taskId))
            assertTrue("état $etat", nouveauSender.calls.isEmpty())
            assertEquals("état $etat", listOf("taskAck::"), resume())
            assertEquals("état $etat", ligne, store.find(taskId))
        }
    }

    @Test
    fun un_rejet_avant_envoi_est_persiste_en_FAILED_avec_son_motif_sans_passer_par_SENDING() {
        fun verifie(trame: String, taskId: String, motif: String) {
            runner.onFrame(trame)
            val ligne = store.find(taskId)!!
            assertEquals(motif, TaskState.FAILED, ligne.state)
            assertEquals(motif, ligne.reason)
            assertEquals(motif, ResultEntry(1_000, acked = false), ligne.failed)
            assertFalse(motif, store.ecritures.any { it.state == TaskState.SENDING })
        }
        fun nouvelId() = UUID.randomUUID().toString()

        nouvelId().let { verifie(task(it, to = "0612345678"), it, "INVALID_NUMBER") }
        nouvelId().let { verifie(task(it, body = ""), it, "EMPTY_MESSAGE") }
        nouvelId().let { verifie(task(it, body = "a".repeat(1601)), it, "GENERIC_FAILURE") }
        permission = PermissionStatus.DENIED
        nouvelId().let { verifie(task(it), it, "PERMISSION_DENIED") }
        permission = PermissionStatus.GRANTED
        sim = SimStatus.ABSENT
        nouvelId().let { verifie(task(it), it, "SIM_ABSENT") }
        assertTrue(sender.calls.isEmpty())
    }

    @Test
    fun apres_redemarrage_les_resultats_sans_ack_sont_reemis_SENT_avant_DELIVERED() {
        runner.onFrame(task())
        connecte = false
        sender.update(sent)
        sender.update(livre)
        connecte = true
        sorties.clear()
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(listOf("result:SENT:", "result:DELIVERED:"), resume())
        assertEquals(listOf(id, id), sorties.map { JSONObject(it).getString("taskId") })
    }

    @Test
    fun apres_redemarrage_les_resultats_suivent_l_ordre_de_reception_des_taches() {
        runner.onFrame(task(taskId = id2))
        val premier = sender.callback!!
        maintenant = 2_000
        runner.onFrame(task(taskId = id))
        sender.update(sent)
        premier(listOf(sent))
        sorties.clear()
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(listOf(id2, id), sorties.map { JSONObject(it).getString("taskId") })
    }

    @Test
    fun apres_redemarrage_un_echec_sans_ack_est_reemis_avec_le_motif_attendu_par_le_backend() {
        runner.onFrame(task())
        sender.update(echec("SEND_EXCEPTION"))
        sorties.clear()
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(listOf("result:FAILED:UNKNOWN"), resume())
    }

    @Test
    fun un_resultat_acquitte_avant_le_redemarrage_ne_repart_pas() {
        runner.onFrame(task())
        sender.update(sent)
        sender.update(livre)
        runner.onFrame(ack(id, "SENT"))
        sorties.clear()
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(listOf("result:DELIVERED:"), resume())
    }

    @Test
    fun un_ack_recu_apres_le_redemarrage_empeche_toute_nouvelle_emission() {
        runner.onFrame(task())
        sender.update(sent)
        nouveauRunner(FakeSender()).onFrame(ack(id.uppercase(), "SENT"))
        sorties.clear()
        nouveauRunner(FakeSender()).onConnected()
        assertTrue(sorties.isEmpty())
    }

    @Test
    fun la_connexion_purge_les_taches_terminees_trop_anciennes_selon_l_horloge() {
        fun ligne(taskId: String, updatedAt: Long, acquitte: Boolean) = TaskRecord(
            taskId = taskId,
            messageId = messageUuid,
            maskedTo = "+•••••••••78",
            state = TaskState.DELIVERED,
            receivedAt = updatedAt,
            updatedAt = updatedAt,
            delivered = ResultEntry(updatedAt, acquitte),
        )
        store.insertIfAbsent(ligne("ancienne", 1_000, acquitte = true))
        store.insertIfAbsent(ligne("recente", 2_000, acquitte = true))
        store.insertIfAbsent(ligne("sans-ack", 1_000, acquitte = false))
        maintenant = 1_000 + RETENTION_MILLIS + 1
        runner.onConnected()
        assertEquals(setOf("recente", "sans-ack"), store.all().map { it.taskId }.toSet())
        assertEquals(listOf("sans-ack"), sorties.map { JSONObject(it).getString("taskId") })
    }

    // Base en panne : au plus une fois, et aucune donnée dans les logs

    private fun panne() = IllegalStateException("DETAIL-SENSIBLE $corps $numero")

    private fun verifieLogsDErreur() {
        assertTrue(logs.isNotEmpty())
        val tout = logs.joinToString("\n")
        assertFalse(tout.contains("DETAIL-SENSIBLE"))
        assertFalse(tout.contains("424242"))
        assertFalse(tout.contains("612345678"))
    }

    @Test
    fun si_la_tache_ne_peut_pas_etre_enregistree_rien_n_est_emis_ni_envoye() {
        store.panneInsert = panne()
        runner.onFrame(task())
        assertTrue(sorties.isEmpty())
        assertTrue(sender.calls.isEmpty())
        verifieLogsDErreur()
    }

    @Test
    fun si_l_etat_SENDING_ne_peut_pas_etre_ecrit_le_sender_n_est_pas_appele() {
        store.panneUpdate = { if (it.state == TaskState.SENDING) panne() else null }
        runner.onFrame(task())
        assertTrue(sender.calls.isEmpty())
        verifieLogsDErreur()
    }

    @Test
    fun un_resultat_est_emis_meme_si_son_ecriture_echoue_apres_l_envoi() {
        runner.onFrame(task())
        store.panneUpdate = { panne() }
        sender.update(sent)
        assertEquals(listOf("taskAck::", "result:SENT:"), resume())
        verifieLogsDErreur()
    }

    @Test
    fun une_lecture_en_panne_a_la_connexion_ne_fait_pas_planter_l_agent() {
        store.panneAll = panne()
        runner.onConnected()
        assertTrue(sorties.isEmpty())
        verifieLogsDErreur()
    }

    @Test
    fun une_lecture_en_panne_a_la_reception_d_un_ack_ne_fait_pas_planter_l_agent() {
        runner.onFrame(task())
        sender.update(sent)
        logs.clear()
        store.panneFind = panne()
        store.panneAll = panne()
        runner.onFrame(ack(id, "SENT"))
        verifieLogsDErreur()
    }

    // Confidentialité (RG-03, RG-10)

    @Test
    fun la_base_ne_contient_ni_le_message_ni_l_OTP_ni_le_numero_complet() {
        runner.onFrame(task())
        sender.update(sent)
        sender.update(livre)
        runner.onFrame(ack(id, "SENT"))
        runner.onFrame(task(taskId = id2, to = corps))
        sim = SimStatus.ABSENT
        runner.onFrame(task(taskId = UUID.randomUUID().toString()))
        nouveauRunner(FakeSender()).onConnected()

        assertEquals(3, store.all().size)
        assertEquals("+•••••••••78", store.find(id)!!.maskedTo)
        assertEquals("•••", store.find(id2)!!.maskedTo)
        val tout = (store.ecritures + store.all()).joinToString("\n")
        assertFalse(tout.contains("424242"))
        assertFalse(tout.contains("Code secret"))
        assertFalse(tout.contains("612345678"))
        val journal = logs.joinToString("\n")
        assertFalse(journal.contains("424242"))
        assertFalse(journal.contains("612345678"))
    }

    @Test
    fun un_messageId_qui_n_est_pas_un_UUID_est_enregistre_vide() {
        runner.onFrame(task(messageId = corps))
        assertEquals("", store.find(id)!!.messageId)
        assertFalse(store.ecritures.joinToString("\n").contains("424242"))
        assertFalse(logs.joinToString("\n").contains("424242"))
    }

    // Reprise après mort du process (#35, ADR 0012)

    private val senderRedemarre = FakeSender()
    private val accuseLivraison = SegmentResult(sent = false, delivered = true)

    /** La tâche [id] est confiée à SmsManager puis le process meurt avant tout accusé. */
    private fun redemarrage(): TaskRunner {
        runner.onFrame(task())
        sorties.clear()
        logs.clear()
        return nouveauRunner(senderRedemarre)
    }

    /** Process redémarré et connecté : la tâche [id] est passée UNKNOWN. */
    private fun redemarrageEnUnknown(): TaskRunner {
        val relance = redemarrage()
        relance.onConnected()
        assertEquals(TaskState.UNKNOWN, store.find(id)!!.state)
        sorties.clear()
        return relance
    }

    private fun ligneEnBase(etat: TaskState, taskId: String = id) = TaskRecord(
        taskId = taskId,
        messageId = messageUuid,
        maskedTo = "+•••••••••78",
        state = etat,
        receivedAt = 500,
        updatedAt = 600,
    )

    private fun emissions() = sorties.map { JSONObject(it).let { j -> j.getString("taskId") to j.optString("status") } }

    @Test
    fun le_sender_recoit_l_identifiant_de_la_tache_comme_reference() {
        runner.onFrame(task(taskId = id.uppercase()))
        assertEquals(listOf<String?>(id), sender.references)
    }

    @Test
    fun apres_redemarrage_une_tache_en_cours_d_envoi_est_remontee_UNKNOWN_sans_renvoyer_le_SMS() {
        val relance = redemarrage()
        maintenant = 5_000
        relance.onConnected()
        assertEquals(listOf("result:UNKNOWN:"), resume())
        assertEquals(id, JSONObject(sorties[0]).getString("taskId"))
        assertFalse(JSONObject(sorties[0]).has("reason"))
        val ligne = store.find(id)!!
        assertEquals(TaskState.UNKNOWN, ligne.state)
        assertEquals(ResultEntry(5_000, acked = false), ligne.unknown)
        assertEquals(5_000L, ligne.updatedAt)
        assertEquals(1_000L, ligne.receivedAt)
        assertTrue(senderRedemarre.calls.isEmpty())
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun apres_redemarrage_une_tache_seulement_recue_est_aussi_remontee_UNKNOWN() {
        store.insertIfAbsent(ligneEnBase(TaskState.RECEIVED))
        maintenant = 5_000
        runner.onConnected()
        assertEquals(listOf("result:UNKNOWN:"), resume())
        assertEquals(
            ligneEnBase(TaskState.UNKNOWN).copy(unknown = ResultEntry(5_000, acked = false), updatedAt = 5_000),
            store.find(id),
        )
        assertTrue(sender.calls.isEmpty())
    }

    @Test
    fun la_tache_est_enregistree_UNKNOWN_avant_que_le_resultat_parte() {
        val relance = redemarrage()
        var etatAuDepart: TaskState? = null
        surTrame = { etatAuDepart = store.find(id)?.state }
        relance.onConnected()
        assertEquals(TaskState.UNKNOWN, etatAuDepart)
    }

    @Test
    fun apres_redemarrage_une_tache_au_resultat_connu_ne_passe_pas_UNKNOWN() {
        val acquitte = ResultEntry(550, acked = true)
        val lignes = listOf(
            ligneEnBase(TaskState.SENT, "envoyee").copy(sent = acquitte),
            ligneEnBase(TaskState.DELIVERED, "livree").copy(delivered = acquitte),
            ligneEnBase(TaskState.FAILED, "echec").copy(failed = acquitte),
            ligneEnBase(TaskState.UNKNOWN, "inconnue").copy(unknown = acquitte),
        )
        lignes.forEach { store.insertIfAbsent(it) }
        runner.onConnected()
        assertTrue(sorties.isEmpty())
        assertEquals(lignes, store.all())
    }

    @Test
    fun un_envoi_en_cours_dans_ce_process_n_est_jamais_marque_UNKNOWN_meme_a_la_reconnexion() {
        runner.onFrame(task())
        sorties.clear()
        runner.onConnected()
        runner.onConnected()
        assertTrue(sorties.isEmpty())
        assertEquals(TaskState.SENDING, store.find(id)!!.state)
        assertEquals(null, store.find(id)!!.unknown)
        sender.update(sent)
        assertEquals(listOf("result:SENT:"), resume())
    }

    @Test
    fun apres_redemarrage_seule_l_ancienne_tache_passe_UNKNOWN_pas_celle_recue_depuis() {
        val relance = redemarrage()
        relance.onFrame(task(taskId = id2))
        sorties.clear()
        relance.onConnected()
        relance.onConnected()
        assertEquals(listOf(id to "UNKNOWN", id to "UNKNOWN"), emissions())
        assertEquals(TaskState.SENDING, store.find(id2)!!.state)
    }

    @Test
    fun une_tache_redistribuee_au_process_redemarre_reste_declaree_UNKNOWN() {
        val relance = redemarrage()
        relance.onFrame(task())
        relance.onConnected()
        assertEquals(listOf("taskAck::", "result:UNKNOWN:"), resume())
        assertTrue(senderRedemarre.calls.isEmpty())
    }

    @Test
    fun apres_une_mort_du_process_entre_l_envoi_et_l_accuse_aucun_second_SMS_ne_part() {
        val relance = redemarrage()
        relance.onConnected()
        relance.onFrame(task())
        relance.onFrame(task(taskId = id.uppercase()))
        relance.onConnected()
        val troisieme = FakeSender()
        val encore = nouveauRunner(troisieme)
        encore.onFrame(task())
        encore.onConnected()
        assertEquals(1, sender.calls.size)
        assertTrue(senderRedemarre.calls.isEmpty())
        assertTrue(troisieme.calls.isEmpty())
        assertEquals(TaskState.UNKNOWN, store.find(id)!!.state)
        assertTrue(resume().none { it.startsWith("result:FAILED") })
    }

    @Test
    fun apres_une_mort_du_process_suivant_un_SENT_non_acquitte_seul_le_SENT_repart() {
        runner.onFrame(task())
        sender.update(sent)
        sorties.clear()
        nouveauRunner(senderRedemarre).onConnected()
        assertEquals(listOf("result:SENT:"), resume())
        assertTrue(senderRedemarre.calls.isEmpty())
        assertEquals(null, store.find(id)!!.unknown)
    }

    @Test
    fun un_UNKNOWN_sans_ack_est_reemis_a_chaque_connexion_en_gardant_sa_date() {
        val relance = redemarrage()
        maintenant = 5_000
        relance.onConnected()
        maintenant = 9_000
        relance.onConnected()
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(List(3) { "result:UNKNOWN:" }, resume())
        assertEquals(ResultEntry(5_000, acked = false), store.find(id)!!.unknown)
        assertEquals(5_000L, store.find(id)!!.updatedAt)
    }

    @Test
    fun un_ack_UNKNOWN_arrete_la_reemission() {
        val relance = redemarrageEnUnknown()
        relance.onFrame(ack(id, "UNKNOWN"))
        assertTrue(store.find(id)!!.unknown!!.acked)
        relance.onConnected()
        nouveauRunner(FakeSender()).onConnected()
        assertTrue(sorties.isEmpty())
    }

    @Test
    fun un_UNKNOWN_constate_pendant_une_coupure_est_conserve_puis_emis_a_la_connexion_suivante() {
        val relance = redemarrage()
        connecte = false
        relance.onConnected()
        assertEquals(TaskState.UNKNOWN, store.find(id)!!.state)
        assertTrue(sorties.isEmpty())
        connecte = true
        relance.onConnected()
        assertEquals(listOf("result:UNKNOWN:"), resume())
    }

    @Test
    fun apres_redemarrage_UNKNOWN_et_resultats_en_attente_partent_dans_l_ordre_des_taches() {
        runner.onFrame(task(taskId = id2))
        maintenant = 2_000
        runner.onFrame(task(taskId = id))
        sender.update(sent)
        sorties.clear()
        nouveauRunner(senderRedemarre).onConnected()
        assertEquals(listOf(id2 to "UNKNOWN", id to "SENT"), emissions())
    }

    @Test
    fun une_tache_tres_ancienne_sans_resultat_est_declaree_UNKNOWN_et_non_purgee() {
        store.insertIfAbsent(ligneEnBase(TaskState.SENDING))
        maintenant = 600 + 2 * RETENTION_MILLIS
        runner.onConnected()
        assertEquals(listOf("result:UNKNOWN:"), resume())
        assertEquals(TaskState.UNKNOWN, store.find(id)?.state)
    }

    @Test
    fun si_UNKNOWN_ne_peut_pas_etre_ecrit_l_agent_continue_et_reessaie_a_la_connexion_suivante() {
        val relance = redemarrage()
        store.panneUpdate = { panne() }
        relance.onConnected()
        assertEquals(TaskState.SENDING, store.find(id)!!.state)
        verifieLogsDErreur()
        store.panneUpdate = { null }
        sorties.clear()
        relance.onConnected()
        assertEquals(listOf("result:UNKNOWN:"), resume())
        assertEquals(TaskState.UNKNOWN, store.find(id)!!.state)
        assertTrue(senderRedemarre.calls.isEmpty())
    }

    @Test
    fun si_la_base_est_illisible_la_reprise_est_retentee_a_la_connexion_suivante() {
        val relance = redemarrage()
        store.panneAll = panne()
        relance.onConnected()
        assertTrue(sorties.isEmpty())
        verifieLogsDErreur()
        store.panneAll = null
        relance.onConnected()
        assertEquals(listOf("result:UNKNOWN:"), resume())
    }

    // Accusés tardifs : envoi que le process ne suit plus (#35)

    @Test
    fun un_accuse_d_envoi_arrivant_apres_UNKNOWN_est_enregistre_et_remonte_en_SENT() {
        val relance = redemarrageEnUnknown()
        maintenant = 7_000
        relance.onLateReport(id, 1, sent)
        assertEquals(listOf("result:SENT:"), resume())
        assertEquals(id, JSONObject(sorties[0]).getString("taskId"))
        val ligne = store.find(id)!!
        assertEquals(TaskState.SENT, ligne.state)
        assertEquals(ResultEntry(7_000, acked = false), ligne.sent)
        assertTrue(senderRedemarre.calls.isEmpty())
    }

    @Test
    fun un_accuse_arrivant_avant_la_reconnexion_evite_de_declarer_la_tache_UNKNOWN() {
        val relance = redemarrage()
        connecte = false
        relance.onLateReport(id, 1, sent)
        connecte = true
        relance.onConnected()
        assertEquals(listOf("result:SENT:"), resume())
        assertEquals(TaskState.SENT, store.find(id)!!.state)
        assertEquals(null, store.find(id)!!.unknown)
    }

    @Test
    fun un_accuse_de_livraison_tardif_remonte_SENT_puis_DELIVERED() {
        listOf(accuseLivraison, livre).forEach { accuse ->
            val taskId = UUID.randomUUID().toString()
            store.insertIfAbsent(ligneEnBase(TaskState.UNKNOWN, taskId))
            sorties.clear()
            runner.onLateReport(taskId, 1, accuse)
            assertEquals(listOf(taskId to "SENT", taskId to "DELIVERED"), emissions())
            val ligne = store.find(taskId)!!
            assertEquals(TaskState.DELIVERED, ligne.state)
            assertEquals(ResultEntry(1_000, acked = false), ligne.sent)
            assertEquals(ResultEntry(1_000, acked = false), ligne.delivered)
        }
    }

    @Test
    fun une_livraison_tardive_apres_un_SENT_deja_connu_ne_remonte_que_DELIVERED() {
        runner.onFrame(task())
        sender.update(sent)
        sorties.clear()
        nouveauRunner(senderRedemarre).onLateReport(id, 1, accuseLivraison)
        assertEquals(listOf("result:DELIVERED:"), resume())
        assertEquals(TaskState.DELIVERED, store.find(id)!!.state)
    }

    @Test
    fun un_echec_tardif_remonte_FAILED_quel_que_soit_le_nombre_de_segments() {
        listOf(1, 3).forEach { segments ->
            val taskId = UUID.randomUUID().toString()
            store.insertIfAbsent(ligneEnBase(TaskState.UNKNOWN, taskId))
            sorties.clear()
            runner.onLateReport(taskId, segments, echec("NO_SERVICE"))
            assertEquals("$segments segment(s)", listOf("result:FAILED:NO_SERVICE"), resume())
            assertEquals(TaskState.FAILED, store.find(taskId)!!.state)
            assertEquals("NO_SERVICE", store.find(taskId)!!.reason)
        }
    }

    @Test
    fun un_echec_tardif_au_code_hors_liste_est_remonte_avec_le_motif_UNKNOWN() {
        val relance = redemarrageEnUnknown()
        relance.onLateReport(id, 1, echec("SEND_EXCEPTION"))
        assertEquals(listOf("result:FAILED:UNKNOWN"), resume())
        assertEquals(TaskState.FAILED, store.find(id)!!.state)
        assertEquals("UNKNOWN", store.find(id)!!.reason)
    }

    @Test
    fun un_echec_tardif_apres_SENT_est_remonte() {
        val relance = redemarrageEnUnknown()
        relance.onLateReport(id, 1, sent)
        sorties.clear()
        relance.onLateReport(id, 1, echec("RADIO_OFF"))
        assertEquals(listOf("result:FAILED:RADIO_OFF"), resume())
        assertEquals(TaskState.FAILED, store.find(id)!!.state)
    }

    @Test
    fun un_accuse_tardif_d_un_message_en_plusieurs_segments_ne_prouve_pas_l_envoi() {
        val relance = redemarrageEnUnknown()
        val avant = store.find(id)
        listOf(0, 2, 3).forEach { segments ->
            listOf(sent, accuseLivraison, livre).forEach { relance.onLateReport(id, segments, it) }
        }
        assertTrue(sorties.isEmpty())
        assertEquals(avant, store.find(id))
    }

    @Test
    fun un_accuse_tardif_sans_envoi_ni_livraison_ni_echec_est_ignore() {
        val relance = redemarrageEnUnknown()
        val avant = store.find(id)
        relance.onLateReport(id, 1, SegmentResult(sent = false, delivered = false))
        assertTrue(sorties.isEmpty())
        assertEquals(avant, store.find(id))
    }

    @Test
    fun un_accuse_tardif_pour_une_tache_inconnue_est_ignore() {
        listOf(sent, livre, echec("NO_SERVICE")).forEach { runner.onLateReport(id, 1, it) }
        assertTrue(sorties.isEmpty())
        assertTrue(store.all().isEmpty())
    }

    @Test
    fun un_accuse_tardif_sur_une_tache_FAILED_ou_DELIVERED_est_ignore() {
        val lignes = listOf(
            ligneEnBase(TaskState.FAILED, id).copy(reason = "NO_SERVICE", failed = ResultEntry(550, acked = true)),
            ligneEnBase(TaskState.DELIVERED, id2).copy(delivered = ResultEntry(550, acked = true)),
        )
        lignes.forEach { store.insertIfAbsent(it) }
        lignes.forEach { ligne ->
            listOf(sent, accuseLivraison, livre, echec("RADIO_OFF")).forEach {
                runner.onLateReport(ligne.taskId, 1, it)
            }
        }
        assertTrue(sorties.isEmpty())
        assertEquals(lignes.toSet(), store.all().toSet())
    }

    @Test
    fun un_accuse_tardif_repete_n_emet_rien_de_nouveau() {
        val relance = redemarrageEnUnknown()
        relance.onLateReport(id, 1, sent)
        relance.onLateReport(id, 1, sent)
        relance.onLateReport(id, 1, accuseLivraison)
        relance.onLateReport(id, 1, accuseLivraison)
        relance.onLateReport(id, 1, sent)
        assertEquals(listOf("result:SENT:", "result:DELIVERED:"), resume())
    }

    @Test
    fun un_echec_tardif_repete_n_est_remonte_qu_une_fois() {
        val relance = redemarrageEnUnknown()
        relance.onLateReport(id, 2, echec("NO_SERVICE"))
        relance.onLateReport(id, 2, echec("RADIO_OFF"))
        assertEquals(listOf("result:FAILED:NO_SERVICE"), resume())
    }

    @Test
    fun un_accuse_tardif_recu_pendant_une_coupure_remplace_UNKNOWN_et_repart_a_la_connexion() {
        val relance = redemarrageEnUnknown()
        connecte = false
        relance.onLateReport(id, 1, accuseLivraison)
        assertTrue(sorties.isEmpty())
        assertEquals(TaskState.DELIVERED, store.find(id)!!.state)
        connecte = true
        relance.onConnected()
        assertEquals(listOf("result:SENT:", "result:DELIVERED:"), resume())
    }

    @Test
    fun les_accuses_tardifs_n_appellent_jamais_SmsManager_et_ne_journalisent_aucune_donnee() {
        val relance = redemarrageEnUnknown()
        listOf(sent, accuseLivraison, echec("RADIO_OFF")).forEach { relance.onLateReport(id, 1, it) }
        relance.onLateReport(id2, 1, sent)
        relance.onConnected()
        assertEquals(1, sender.calls.size)
        assertTrue(senderRedemarre.calls.isEmpty())
        val tout = logs.joinToString("\n")
        assertFalse(tout.contains("424242"))
        assertFalse(tout.contains("Code secret"))
        assertFalse(tout.contains("612345678"))
    }

    @Test
    fun une_base_en_panne_a_la_reception_d_un_accuse_tardif_ne_fait_pas_planter_l_agent() {
        val relance = redemarrageEnUnknown()
        logs.clear()
        store.panneFind = panne()
        store.panneAll = panne()
        relance.onLateReport(id, 1, sent)
        assertTrue(senderRedemarre.calls.isEmpty())
        verifieLogsDErreur()
    }

    // Plafonds de l'agent (#36, US-24, RG-12)

    private val horsListe = "+2250700000000"

    /** Soumet une nouvelle tâche et rend son identifiant. */
    private fun nouvelleTache(
        cible: TaskRunner = runner,
        to: String = numero,
        body: String = corps,
    ): String {
        val taskId = UUID.randomUUID().toString()
        cible.onFrame(task(taskId = taskId, to = to, body = body))
        return taskId
    }

    /** La tâche est FAILED avec ce motif, remontée au backend et sans rien consommer. */
    private fun verifieRefus(taskId: String, motif: String) {
        val ligne = store.find(taskId)!!
        assertEquals(motif, TaskState.FAILED, ligne.state)
        assertEquals(motif, ligne.reason)
        assertEquals(motif, null, ligne.sendingAt)
        assertEquals(motif, 0, ligne.segments)
        assertFalse(motif, store.ecritures.any { it.taskId == taskId && it.state == TaskState.SENDING })
        assertEquals("result:FAILED:$motif", resume().last())
        assertEquals(taskId, JSONObject(sorties.last()).getString("taskId"))
    }

    @Test
    fun un_numero_hors_liste_est_refuse_avant_SmsManager_avec_son_motif() {
        val taskId = nouvelleTache(to = horsListe)
        assertTrue(sender.calls.isEmpty())
        assertEquals(listOf("taskAck::", "result:FAILED:PREFIX_NOT_ALLOWED"), resume())
        verifieRefus(taskId, "PREFIX_NOT_ALLOWED")
        val journal = logs.joinToString("\n")
        assertFalse(journal.contains("424242"))
        assertFalse(journal.contains("700000000"))
    }

    @Test
    fun avec_une_liste_vide_aucun_SMS_ne_part() {
        limites = SendLimits()
        val taskId = nouvelleTache()
        assertTrue(sender.calls.isEmpty())
        verifieRefus(taskId, "PREFIX_NOT_ALLOWED")
    }

    @Test
    fun un_changement_de_liste_vaut_des_la_tache_suivante_sans_nouveau_runner() {
        nouvelleTache(to = horsListe)
        assertTrue(sender.calls.isEmpty())
        limites = SendLimits(allowedPrefixes = listOf("+225"))
        nouvelleTache(to = horsListe)
        assertEquals(listOf(horsListe to corps), sender.calls)
        val refusee = nouvelleTache(to = numero)
        assertEquals(1, sender.calls.size)
        verifieRefus(refusee, "PREFIX_NOT_ALLOWED")
    }

    @Test
    fun un_changement_de_plafond_vaut_des_la_tache_suivante() {
        limites = limites.copy(maxPerMinute = 1)
        nouvelleTache()
        verifieRefus(nouvelleTache(), "AGENT_RATE_LIMIT")
        limites = limites.copy(maxPerMinute = 2)
        nouvelleTache()
        assertEquals(2, sender.calls.size)
    }

    @Test
    fun au_dela_du_quota_quotidien_la_tache_est_refusee_jusqu_a_expiration_de_la_fenetre() {
        limites = limites.copy(maxPerDay = 2)
        nouvelleTache()
        maintenant += RATE_WINDOW_MILLIS
        nouvelleTache()
        maintenant += RATE_WINDOW_MILLIS
        val refusee = nouvelleTache()
        assertEquals(2, sender.calls.size)
        verifieRefus(refusee, "AGENT_DAILY_QUOTA")

        maintenant = 1_000 + QUOTA_WINDOW_MILLIS
        nouvelleTache()
        assertEquals(3, sender.calls.size)
    }

    @Test
    fun au_dela_du_debit_la_tache_est_refusee_jusqu_a_la_minute_suivante() {
        limites = limites.copy(maxPerMinute = 2)
        nouvelleTache()
        nouvelleTache()
        maintenant = 1_000 + RATE_WINDOW_MILLIS - 1
        val refusee = nouvelleTache()
        assertEquals(2, sender.calls.size)
        verifieRefus(refusee, "AGENT_RATE_LIMIT")

        maintenant = 1_000 + RATE_WINDOW_MILLIS
        nouvelleTache()
        assertEquals(3, sender.calls.size)
    }

    @Test
    fun avec_les_plafonds_par_defaut_le_26e_SMS_de_la_minute_est_refuse() {
        repeat(25) { nouvelleTache() }
        assertEquals(25, sender.calls.size)
        val refusee = nouvelleTache()
        assertEquals(25, sender.calls.size)
        verifieRefus(refusee, "AGENT_RATE_LIMIT")
    }

    @Test
    fun une_tache_refusee_n_est_jamais_renvoyee_automatiquement() {
        limites = limites.copy(maxPerMinute = 1)
        nouvelleTache()
        val refusee = nouvelleTache()
        maintenant += QUOTA_WINDOW_MILLIS
        sorties.clear()
        runner.onFrame(task(taskId = refusee))
        assertEquals(listOf("taskAck::"), resume())
        runner.onConnected()
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun une_tache_deja_envoyee_redistribuee_au_plafond_est_seulement_reaccusee() {
        limites = limites.copy(maxPerMinute = 1)
        runner.onFrame(task())
        sorties.clear()
        runner.onFrame(task())
        assertEquals(listOf("taskAck::"), resume())
        assertEquals(TaskState.SENDING, store.find(id)!!.state)
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun un_message_en_plusieurs_segments_consomme_autant_que_ses_segments() {
        limites = limites.copy(maxPerMinute = 5)
        sender.segments = 3
        nouvelleTache()
        val refusee = nouvelleTache()
        assertEquals(1, sender.calls.size)
        verifieRefus(refusee, "AGENT_RATE_LIMIT")
        sender.segments = 2
        nouvelleTache()
        assertEquals(2, sender.calls.size)
        assertEquals(List(3) { corps }, sender.textesComptes)
    }

    @Test
    fun les_segments_comptent_aussi_dans_le_quota_quotidien() {
        limites = limites.copy(maxPerDay = 4)
        sender.segments = 3
        nouvelleTache()
        maintenant += RATE_WINDOW_MILLIS
        sender.segments = 2
        val refusee = nouvelleTache()
        assertEquals(1, sender.calls.size)
        verifieRefus(refusee, "AGENT_DAILY_QUOTA")
    }

    @Test
    fun la_date_d_envoi_et_les_segments_sont_ecrits_en_une_fois_avant_l_appel_au_sender() {
        var ecrituresAuDepart = emptyList<TaskRecord>()
        sender.segments = 3
        sender.auMomentDeLEnvoi = { ecrituresAuDepart = store.ecritures.toList() }
        maintenant = 4_000
        runner.onFrame(task())
        assertEquals(listOf(TaskState.RECEIVED, TaskState.SENDING), ecrituresAuDepart.map { it.state })
        assertEquals(4_000L, ecrituresAuDepart.last().sendingAt)
        assertEquals(3, ecrituresAuDepart.last().segments)
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun les_resultats_et_les_ack_conservent_la_date_d_envoi_et_les_segments() {
        sender.segments = 2
        runner.onFrame(task())
        maintenant = 2_000
        sender.update(sent, sent)
        maintenant = 3_000
        sender.update(livre, livre)
        runner.onFrame(ack(id, "SENT"))
        val ligne = store.find(id)!!
        assertEquals(TaskState.DELIVERED, ligne.state)
        assertEquals(1_000L, ligne.sendingAt)
        assertEquals(2, ligne.segments)
    }

    @Test
    fun apres_redemarrage_le_debit_deja_consomme_reste_compte() {
        limites = limites.copy(maxPerMinute = 1)
        nouvelleTache()
        val nouveauSender = FakeSender()
        val refusee = nouvelleTache(nouveauRunner(nouveauSender))
        assertTrue(nouveauSender.calls.isEmpty())
        verifieRefus(refusee, "AGENT_RATE_LIMIT")
    }

    @Test
    fun apres_redemarrage_le_quota_quotidien_deja_consomme_reste_compte() {
        limites = limites.copy(maxPerDay = 1)
        nouvelleTache()
        maintenant += 2 * RATE_WINDOW_MILLIS
        val nouveauSender = FakeSender()
        val refusee = nouvelleTache(nouveauRunner(nouveauSender))
        assertTrue(nouveauSender.calls.isEmpty())
        verifieRefus(refusee, "AGENT_DAILY_QUOTA")
    }

    @Test
    fun un_envoi_echoue_chez_SmsManager_consomme_quand_meme_le_plafond() {
        limites = limites.copy(maxPerMinute = 1)
        runner.onFrame(task())
        sender.update(echec("NO_SERVICE"))
        assertEquals(1_000L, store.find(id)!!.sendingAt)
        verifieRefus(nouvelleTache(), "AGENT_RATE_LIMIT")
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun un_envoi_devenu_UNKNOWN_consomme_toujours_le_plafond() {
        limites = limites.copy(maxPerMinute = 1)
        val relance = redemarrageEnUnknown()
        assertEquals(1_000L, store.find(id)!!.sendingAt)
        assertEquals(1, store.find(id)!!.segments)
        verifieRefus(nouvelleTache(relance), "AGENT_RATE_LIMIT")
        assertTrue(senderRedemarre.calls.isEmpty())
    }

    @Test
    fun les_taches_refusees_ne_consomment_rien() {
        limites = limites.copy(maxPerMinute = 2, maxPerDay = 2)
        nouvelleTache(to = horsListe)
        nouvelleTache(to = "0612345678")
        nouvelleTache(body = "a".repeat(1601))
        sim = SimStatus.ABSENT
        nouvelleTache()
        sim = SimStatus.READY
        sender.segments = 3
        nouvelleTache()
        assertTrue(sender.calls.isEmpty())
        assertTrue(store.all().all { it.sendingAt == null && it.segments == 0 })

        sender.segments = 1
        nouvelleTache()
        nouvelleTache()
        assertEquals(2, sender.calls.size)
    }

    @Test
    fun un_numero_invalide_garde_INVALID_NUMBER_meme_hors_liste() {
        limites = SendLimits()
        verifieRefus(nouvelleTache(to = "0612345678"), "INVALID_NUMBER")
        assertTrue(sender.calls.isEmpty())
    }

    @Test
    fun les_controles_existants_passent_avant_les_plafonds() {
        limites = SendLimits()
        verifieRefus(nouvelleTache(body = "a".repeat(1601)), "GENERIC_FAILURE")
        verifieRefus(nouvelleTache(body = ""), "EMPTY_MESSAGE")
        permission = PermissionStatus.DENIED
        verifieRefus(nouvelleTache(), "PERMISSION_DENIED")
        permission = PermissionStatus.GRANTED
        sim = SimStatus.ABSENT
        verifieRefus(nouvelleTache(), "SIM_ABSENT")
        assertTrue(sender.calls.isEmpty())
    }

    @Test
    fun les_motifs_de_plafond_sont_transmis_tels_quels_au_backend() {
        listOf("PREFIX_NOT_ALLOWED", "AGENT_DAILY_QUOTA", "AGENT_RATE_LIMIT").forEach { motif ->
            assertEquals(motif, reasonForBackend(motif))
        }
    }

    @Test
    fun un_refus_constate_pendant_une_coupure_repart_avec_son_motif_apres_redemarrage() {
        connecte = false
        nouvelleTache(to = horsListe)
        assertTrue(sorties.isEmpty())
        connecte = true
        nouveauRunner(FakeSender()).onConnected()
        assertEquals(listOf("result:FAILED:PREFIX_NOT_ALLOWED"), resume())
    }

    @Test
    fun si_l_historique_est_illisible_rien_ne_part_et_aucun_resultat_n_est_remonte() {
        store.panneAll = panne()
        runner.onFrame(task())
        assertTrue(sender.calls.isEmpty())
        assertEquals(listOf("taskAck::"), resume())
        val ligne = store.find(id)!!
        assertEquals(TaskState.RECEIVED, ligne.state)
        assertEquals(null, ligne.sendingAt)
        verifieLogsDErreur()
    }

    @Test
    fun si_la_date_d_envoi_ne_peut_pas_etre_ecrite_rien_ne_part_et_aucun_resultat_n_est_remonte() {
        store.panneUpdate = { if (it.state == TaskState.SENDING) panne() else null }
        runner.onFrame(task())
        assertTrue(sender.calls.isEmpty())
        assertEquals(listOf("taskAck::"), resume())
        assertEquals(null, store.find(id)!!.sendingAt)
        verifieLogsDErreur()
    }
}
