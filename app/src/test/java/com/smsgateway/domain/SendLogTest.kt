package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SendLogTest {

    private val number = "+2250700000000"

    @Test
    fun un_journal_neuf_est_vide() {
        assertTrue(SendLog().entries.isEmpty())
    }

    @Test
    fun une_entree_contient_numero_date_apercu_resultat_et_motif() {
        val log = SendLog()
        log.add(number, "Bonjour", 1_000L, SendStatus.FAILED, FailureReason("RADIO_OFF"))
        assertEquals(
            listOf(LogEntry(number, 1_000L, "Bonjour", SendStatus.FAILED, FailureReason("RADIO_OFF"))),
            log.entries,
        )
    }

    @Test
    fun le_motif_est_absent_par_defaut() {
        val log = SendLog()
        log.add(number, "Bonjour", 1_000L, SendStatus.REQUESTED)
        assertEquals(null, log.entries.single().failure)
    }

    @Test
    fun les_chiffres_de_lapercu_sont_masques() {
        val log = SendLog()
        log.add(number, "Votre code 123456", 1L, SendStatus.REQUESTED)
        assertEquals("Votre code ••••••", log.entries.single().preview)
    }

    @Test
    fun lapercu_est_tronque_a_30_caracteres_avant_masquage() {
        val log = SendLog()
        log.add(number, "a".repeat(29) + "12" + "b".repeat(10), 1L, SendStatus.REQUESTED)
        assertEquals("a".repeat(29) + "•", log.entries.single().preview)
        assertEquals(30, log.entries.single().preview.length)
    }

    @Test
    fun les_entrees_sont_ordonnees_de_la_plus_recente_a_la_plus_ancienne() {
        val log = SendLog()
        log.add(number, "premier", 1L, SendStatus.SENT)
        log.add(number, "second", 2L, SendStatus.SENT)
        assertEquals(listOf(2L, 1L), log.entries.map { it.timestampMillis })
    }

    @Test
    fun updateLast_fait_passer_la_meme_ligne_de_sent_a_delivered() {
        val log = SendLog()
        log.add(number, "test", 5L, SendStatus.REQUESTED)
        log.updateLast(SendStatus.SENT)
        log.updateLast(SendStatus.DELIVERED)
        assertEquals(1, log.entries.size)
        assertEquals(SendStatus.DELIVERED, log.entries.single().status)
        assertEquals(5L, log.entries.single().timestampMillis)
    }

    @Test
    fun updateLast_ne_modifie_que_lentree_la_plus_recente() {
        val log = SendLog()
        log.add(number, "ancien", 1L, SendStatus.SENT)
        log.add(number, "recent", 2L, SendStatus.REQUESTED)
        log.updateLast(SendStatus.FAILED, FailureReason("NO_SERVICE"))
        assertEquals(SendStatus.FAILED, log.entries[0].status)
        assertEquals(FailureReason("NO_SERVICE"), log.entries[0].failure)
        assertEquals(SendStatus.SENT, log.entries[1].status)
    }

    @Test
    fun updateLast_sur_journal_vide_ne_fait_rien() {
        val log = SendLog()
        log.updateLast(SendStatus.SENT)
        assertTrue(log.entries.isEmpty())
    }
}
