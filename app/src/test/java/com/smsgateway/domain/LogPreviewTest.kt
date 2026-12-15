package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class LogPreviewTest {

    @Test
    fun chaque_chiffre_est_masque() {
        assertEquals("code ••••", maskPreview("code 1234"))
    }

    @Test
    fun chaine_sans_chiffre_reste_inchangee() {
        assertEquals("Bonjour tout le monde", maskPreview("Bonjour tout le monde"))
    }

    @Test
    fun chaine_vide_reste_vide() {
        assertEquals("", maskPreview(""))
    }

    @Test
    fun chiffres_disperses_sont_tous_masques() {
        assertEquals("a•b••c•", maskPreview("a1b22c3"))
    }
}
