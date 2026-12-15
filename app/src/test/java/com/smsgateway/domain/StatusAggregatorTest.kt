package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test

class StatusAggregatorTest {

    private val envoye = SegmentResult(sent = true, delivered = false)
    private val livre = SegmentResult(sent = true, delivered = true)
    private val echec = SegmentResult(sent = false, delivered = false, failure = FailureReason("GENERIC_FAILURE"))

    @Test
    fun un_segment_en_echec_donne_FAILED_avec_le_motif() {
        val r = StatusAggregator.aggregate(listOf(envoye, echec))
        assertEquals(SendStatus.FAILED, r.status)
        assertEquals(FailureReason("GENERIC_FAILURE"), r.failure)
    }

    @Test
    fun un_seul_segment_en_echec_donne_FAILED() {
        assertEquals(SendStatus.FAILED, StatusAggregator.aggregate(listOf(echec)).status)
    }

    @Test
    fun tous_segments_envoyes_sans_accuse_donnent_SENT() {
        val r = StatusAggregator.aggregate(listOf(envoye, envoye))
        assertEquals(SendStatus.SENT, r.status)
        assertEquals(null, r.failure)
    }

    @Test
    fun tous_segments_livres_donnent_DELIVERED() {
        val r = StatusAggregator.aggregate(listOf(livre, livre))
        assertEquals(SendStatus.DELIVERED, r.status)
        assertEquals(null, r.failure)
    }

    @Test
    fun livraison_partielle_reste_SENT() {
        assertEquals(SendStatus.SENT, StatusAggregator.aggregate(listOf(livre, envoye)).status)
    }

    @Test
    fun livraison_absente_ne_donne_jamais_DELIVERED() {
        assertNotEquals(SendStatus.DELIVERED, StatusAggregator.aggregate(listOf(envoye)).status)
    }

    // Choix documente : une liste vide (aucun segment observe) est FAILED, jamais SENT ni DELIVERED,
    // car rien ne prouve qu'un envoi a eu lieu.
    @Test
    fun liste_vide_donne_FAILED() {
        assertEquals(SendStatus.FAILED, StatusAggregator.aggregate(emptyList()).status)
    }
}
