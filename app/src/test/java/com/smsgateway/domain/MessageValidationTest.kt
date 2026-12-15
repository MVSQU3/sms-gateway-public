package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class MessageValidationTest {

    @Test
    fun message_normal_est_accepte() {
        assertEquals(MessageValidation.Valid("Bonjour"), validateMessage("Bonjour"))
    }

    @Test
    fun message_vide_est_rejete() {
        assertEquals(MessageValidation.Empty, validateMessage(""))
    }

    @Test
    fun message_compose_uniquement_de_blancs_est_rejete() {
        assertEquals(MessageValidation.Empty, validateMessage("  \t\n "))
    }
}
