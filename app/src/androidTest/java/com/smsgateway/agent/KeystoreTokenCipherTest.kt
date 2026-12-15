package com.smsgateway.agent

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.security.KeyStore

@RunWith(AndroidJUnit4::class)
class KeystoreTokenCipherTest {

    // Jamais l'alias par défaut : c'est la clé réelle de l'agent installé.
    private val alias = "token-cipher-test"
    private val corps = "Ab0-_".repeat(8) + "xyz"
    private val token = "smsgw_agent_$corps"

    @Before
    @After
    fun supprimerLaCle() {
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
    }

    private fun cipher() = KeystoreTokenCipher(alias)

    @Test
    fun un_token_chiffre_est_relu_a_l_identique_par_une_nouvelle_instance() {
        val chiffre = cipher().encrypt(token)
        assertEquals(token, cipher().decrypt(chiffre))
    }

    @Test
    fun la_valeur_chiffree_ne_contient_pas_le_token() {
        val chiffre = cipher().encrypt(token)
        assertFalse(chiffre.contains(token))
        assertFalse(chiffre.contains(corps))
    }

    @Test
    fun deux_chiffrements_du_meme_token_different() {
        assertNotEquals(cipher().encrypt(token), cipher().encrypt(token))
    }

    @Test
    fun une_donnee_alteree_est_refusee() {
        val chiffre = cipher().encrypt(token)
        val milieu = chiffre.length / 2
        val remplacement = if (chiffre[milieu] == 'A') 'B' else 'A'
        val altere = chiffre.substring(0, milieu) + remplacement + chiffre.substring(milieu + 1)
        assertThrows(Exception::class.java) { cipher().decrypt(altere) }
    }

    @Test
    fun une_donnee_qui_n_est_pas_un_chiffre_est_refusee() {
        cipher().encrypt(token)
        listOf("", "pas un chiffré", token).forEach { donnee ->
            assertThrows(Exception::class.java) { cipher().decrypt(donnee) }
        }
    }
}
