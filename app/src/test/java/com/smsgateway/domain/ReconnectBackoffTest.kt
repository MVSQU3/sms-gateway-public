package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ReconnectBackoffTest {

    private fun ReconnectBackoff.delais(n: Int) = List(n) { nextDelayMillis() }

    @Test
    fun les_delais_doublent_a_partir_d_une_seconde() {
        assertEquals(listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 32_000L), ReconnectBackoff().delais(6))
    }

    @Test
    fun le_delai_est_plafonne_a_soixante_secondes() {
        assertEquals(listOf(60_000L, 60_000L, 60_000L), ReconnectBackoff().delais(9).takeLast(3))
    }

    @Test
    fun la_base_et_le_plafond_sont_configurables() {
        val backoff = ReconnectBackoff(baseMillis = 500, maxMillis = 3_000)
        assertEquals(listOf(500L, 1_000L, 2_000L, 3_000L, 3_000L), backoff.delais(5))
    }

    @Test
    fun la_remise_a_zero_repart_de_la_base() {
        val backoff = ReconnectBackoff()
        backoff.delais(5)
        backoff.reset()
        assertEquals(listOf(1_000L, 2_000L), backoff.delais(2))
    }

    @Test
    fun des_milliers_d_appels_ne_debordent_jamais() {
        val delais = ReconnectBackoff().delais(10_000)
        assertEquals(emptyList<Long>(), delais.drop(6).filter { it != 60_000L })
    }

    @Test
    fun un_plafond_enorme_ne_provoque_pas_de_debordement() {
        val delais = ReconnectBackoff(baseMillis = 1_000, maxMillis = Long.MAX_VALUE).delais(10_000)
        assertTrue(delais.zipWithNext().all { (a, b) -> a > 0 && b >= a })
        assertEquals(Long.MAX_VALUE, delais.last())
    }
}
