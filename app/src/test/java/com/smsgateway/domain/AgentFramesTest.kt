package com.smsgateway.domain

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class AgentFramesTest {

    private val id = "123e4567-e89b-42d3-a456-426614174000"
    private val msg = "223e4567-e89b-42d3-a456-426614174001"

    private fun task(taskId: String = id) =
        """{"v":1,"type":"task","taskId":"$taskId","messageId":"$msg","to":"+33612345678","body":"Bonjour"}"""

    @Test
    fun une_trame_task_valide_est_lue() {
        assertEquals(
            IncomingFrame.Task(AgentTask(id, msg, "+33612345678", "Bonjour")),
            parseFrame(task()),
        )
    }

    @Test
    fun une_trame_de_version_2_est_ignoree() {
        assertEquals(IncomingFrame.Ignored, parseFrame(task().replace("\"v\":1", "\"v\":2")))
    }

    @Test
    fun un_type_inconnu_est_ignore() {
        assertEquals(IncomingFrame.Ignored, parseFrame(task().replace("\"task\"", "\"inconnu\"")))
    }

    @Test
    fun un_json_casse_est_ignore_sans_exception() {
        assertEquals(IncomingFrame.Ignored, parseFrame("{pas du json"))
        assertEquals(IncomingFrame.Ignored, parseFrame(""))
    }

    @Test
    fun un_taskId_qui_n_est_pas_un_uuid_est_ignore() {
        assertEquals(IncomingFrame.Ignored, parseFrame(task("pas-un-uuid")))
    }

    @Test
    fun le_taskId_est_normalise_en_minuscules() {
        assertEquals(
            IncomingFrame.Task(AgentTask(id, msg, "+33612345678", "Bonjour")),
            parseFrame(task(id.uppercase())),
        )
        assertEquals(
            IncomingFrame.Ack(id, SendStatus.SENT),
            parseFrame("""{"v":1,"type":"ack","taskId":"${id.uppercase()}","status":"SENT"}"""),
        )
    }

    @Test
    fun un_champ_manquant_fait_ignorer_la_trame() {
        assertEquals(IncomingFrame.Ignored, parseFrame(task().replace("\"to\":\"+33612345678\",", "")))
        assertEquals(IncomingFrame.Ignored, parseFrame(task().replace(",\"body\":\"Bonjour\"", "")))
    }

    @Test
    fun une_trame_ack_valide_est_lue_pour_chaque_statut() {
        listOf(SendStatus.SENT, SendStatus.DELIVERED, SendStatus.FAILED).forEach {
            assertEquals(
                IncomingFrame.Ack(id, it),
                parseFrame("""{"v":1,"type":"ack","taskId":"$id","status":"${it.name}"}"""),
            )
        }
    }

    @Test
    fun un_ack_de_statut_inconnu_est_ignore() {
        assertEquals(IncomingFrame.Ignored, parseFrame("""{"v":1,"type":"ack","taskId":"$id","status":"BIZARRE"}"""))
    }

    @Test
    fun taskAck_produit_la_trame_attendue() {
        val json = JSONObject(taskAckFrame(id))
        assertEquals(1, json.getInt("v"))
        assertEquals("taskAck", json.getString("type"))
        assertEquals(id, json.getString("taskId"))
    }

    @Test
    fun result_FAILED_contient_le_motif() {
        val json = JSONObject(resultFrame(id, SendStatus.FAILED, "NO_SERVICE"))
        assertEquals(1, json.getInt("v"))
        assertEquals("result", json.getString("type"))
        assertEquals(id, json.getString("taskId"))
        assertEquals("FAILED", json.getString("status"))
        assertEquals("NO_SERVICE", json.getString("reason"))
    }

    @Test
    fun result_omet_le_motif_si_null_ou_si_le_statut_n_est_pas_FAILED() {
        val sansMotif = JSONObject(resultFrame(id, SendStatus.SENT, null))
        assertEquals("SENT", sansMotif.getString("status"))
        assertFalse(sansMotif.has("reason"))
        val livre = JSONObject(resultFrame(id, SendStatus.DELIVERED, "NO_SERVICE"))
        assertEquals("DELIVERED", livre.getString("status"))
        assertFalse(livre.has("reason"))
        assertFalse(JSONObject(resultFrame(id, SendStatus.FAILED, null)).has("reason"))
    }

    // Statut UNKNOWN (#35)

    @Test
    fun result_UNKNOWN_n_a_jamais_de_motif() {
        listOf(null, "NO_SERVICE").forEach { motif ->
            val json = JSONObject(resultFrame(id, SendStatus.UNKNOWN, motif))
            assertEquals("result", json.getString("type"))
            assertEquals(id, json.getString("taskId"))
            assertEquals("UNKNOWN", json.getString("status"))
            assertFalse(json.has("reason"))
        }
    }

    @Test
    fun un_ack_UNKNOWN_est_lu() {
        assertEquals(
            IncomingFrame.Ack(id, SendStatus.UNKNOWN),
            parseFrame("""{"v":1,"type":"ack","taskId":"$id","status":"UNKNOWN"}"""),
        )
    }
}
