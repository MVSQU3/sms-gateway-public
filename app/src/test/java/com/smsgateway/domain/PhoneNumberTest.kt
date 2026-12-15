package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PhoneNumberTest {

    private fun assertInvalide(input: String) {
        assertTrue("attendu rejet pour '$input'", validatePhoneNumber(input) is PhoneValidation.Invalid)
    }

    @Test
    fun numero_E164_valide_est_accepte() {
        assertEquals(PhoneValidation.Valid("+2250700000000"), validatePhoneNumber("+2250700000000"))
    }

    @Test
    fun numero_de_8_chiffres_apres_plus_est_accepte() {
        assertEquals(PhoneValidation.Valid("+12345678"), validatePhoneNumber("+12345678"))
    }

    @Test
    fun numero_de_15_chiffres_apres_plus_est_accepte() {
        assertEquals(PhoneValidation.Valid("+123456789012345"), validatePhoneNumber("+123456789012345"))
    }

    @Test
    fun numero_sans_plus_est_rejete() {
        assertInvalide("2250700000000")
    }

    @Test
    fun numero_avec_espaces_est_rejete() {
        assertInvalide("+225 07 00 00 00 00")
    }

    @Test
    fun numero_avec_espace_en_bordure_est_rejete() {
        assertInvalide(" +2250700000000")
    }

    @Test
    fun numero_trop_court_est_rejete() {
        assertInvalide("+1234567")
    }

    @Test
    fun numero_trop_long_est_rejete() {
        assertInvalide("+1234567890123456")
    }

    @Test
    fun numero_dont_le_premier_chiffre_est_zero_est_rejete() {
        assertInvalide("+0123456789")
    }

    @Test
    fun numero_avec_lettres_est_rejete() {
        assertInvalide("+22507abc0000")
    }

    @Test
    fun numero_vide_est_rejete() {
        assertInvalide("")
    }

    @Test
    fun plus_seul_est_rejete() {
        assertInvalide("+")
    }
}
