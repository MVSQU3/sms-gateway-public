package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.security.GeneralSecurityException

/** Protection du token agent et migration depuis les préférences en clair (#37, US-25). */
class TokenVaultTest {

    private class FakePrefs : SecretPrefs {
        val valeurs = mutableMapOf<String, String>()

        /** Chaque écriture demandée, telle quelle. */
        val ecritures = mutableListOf<Map<String, String?>>()
        var enPanne = false

        override fun read(key: String): String? = valeurs[key]

        override fun write(values: Map<String, String?>): Boolean {
            ecritures += values.toMap()
            if (enPanne) return false
            values.forEach { (cle, valeur) -> if (valeur == null) valeurs.remove(cle) else valeurs[cle] = valeur }
            return true
        }
    }

    /** Chiffrement factice : le résultat ne contient pas le clair. */
    private class FakeCipher : TokenCipher {
        var panneChiffrement: Exception? = null
        var panneDechiffrement: Exception? = null

        override fun encrypt(plain: String): String {
            panneChiffrement?.let { throw it }
            return "chiffre:" + plain.reversed()
        }

        override fun decrypt(encoded: String): String {
            panneDechiffrement?.let { throw it }
            require(encoded.startsWith("chiffre:")) { "donnée illisible" }
            return encoded.removePrefix("chiffre:").reversed()
        }
    }

    private val corps = "Ab0-_".repeat(8) + "xyz"
    private val token = "smsgw_agent_$corps"
    private val ancienToken = "smsgw_agent_" + "z".repeat(43)

    private val prefs = FakePrefs()
    private val cipher = FakeCipher()
    private val logs = mutableListOf<String>()
    private val coffre = TokenVault(prefs, cipher) { logs += it }

    private fun chiffre(clair: String) = "chiffre:" + clair.reversed()

    // L'exception cite le token : rien de son message ne doit être journalisé.
    private fun panne() = GeneralSecurityException("DETAIL-SENSIBLE $token")

    private fun verifieLogDEchec() {
        assertTrue("échec non journalisé", logs.isNotEmpty())
        val journal = logs.joinToString("\n")
        assertTrue(journal.contains("GeneralSecurityException"))
        assertFalse(journal.contains("DETAIL-SENSIBLE"))
        assertFalse(journal.contains(corps))
    }

    private fun verifieJamaisEcritEnClair() {
        assertFalse(prefs.ecritures.any { ecriture -> ecriture.values.any { it?.contains(corps) == true } })
    }

    @Test
    fun sans_rien_d_enregistre_le_token_est_vide_et_rien_n_est_ecrit() {
        assertEquals("", coffre.read())
        assertTrue(prefs.ecritures.isEmpty())
    }

    @Test
    fun un_token_enregistre_est_chiffre_en_une_seule_ecriture() {
        coffre.save(token)
        assertEquals(listOf(mapOf("tokenEncrypted" to chiffre(token), "token" to null)), prefs.ecritures)
        verifieJamaisEcritEnClair()
        assertEquals(token, coffre.read())
    }

    @Test
    fun un_token_enregistre_est_relu_par_une_nouvelle_instance() {
        coffre.save(token)
        assertEquals(token, TokenVault(prefs, cipher).read())
    }

    @Test
    fun l_enregistrement_supprime_l_ancien_token_en_clair_dans_la_meme_ecriture() {
        prefs.valeurs["token"] = ancienToken
        coffre.save(token)
        assertEquals(1, prefs.ecritures.size)
        assertEquals(mapOf("tokenEncrypted" to chiffre(token)), prefs.valeurs)
    }

    @Test
    fun un_ancien_token_en_clair_est_migre_en_une_seule_ecriture_a_la_lecture() {
        prefs.valeurs["token"] = token
        assertEquals(token, coffre.read())
        assertEquals(listOf(mapOf("tokenEncrypted" to chiffre(token), "token" to null)), prefs.ecritures)
        assertEquals(mapOf("tokenEncrypted" to chiffre(token)), prefs.valeurs)
        verifieJamaisEcritEnClair()
    }

    @Test
    fun apres_migration_les_lectures_suivantes_n_ecrivent_plus_rien() {
        prefs.valeurs["token"] = token
        coffre.read()
        assertEquals(token, coffre.read())
        assertEquals(1, prefs.ecritures.size)
    }

    @Test
    fun le_token_en_clair_est_prioritaire_sur_la_valeur_chiffree() {
        prefs.valeurs["token"] = token
        prefs.valeurs["tokenEncrypted"] = chiffre(ancienToken)
        assertEquals(token, coffre.read())
        assertEquals(mapOf("tokenEncrypted" to chiffre(token)), prefs.valeurs)
    }

    @Test
    fun si_la_migration_ne_peut_pas_chiffrer_rien_n_est_touche_et_le_token_reste_utilisable() {
        prefs.valeurs["token"] = token
        prefs.valeurs["tokenEncrypted"] = chiffre(ancienToken)
        cipher.panneChiffrement = panne()
        assertEquals(token, coffre.read())
        assertTrue(prefs.ecritures.isEmpty())
        assertEquals(mapOf("token" to token, "tokenEncrypted" to chiffre(ancienToken)), prefs.valeurs)
        verifieLogDEchec()
    }

    @Test
    fun une_migration_echouee_est_retentee_a_la_lecture_suivante() {
        prefs.valeurs["token"] = token
        cipher.panneChiffrement = panne()
        coffre.read()
        cipher.panneChiffrement = null
        assertEquals(token, coffre.read())
        assertEquals(mapOf("tokenEncrypted" to chiffre(token)), prefs.valeurs)
    }

    @Test
    fun si_la_migration_ne_peut_pas_etre_ecrite_le_token_reste_utilisable_et_l_essai_est_refait() {
        prefs.valeurs["token"] = token
        prefs.enPanne = true
        assertEquals(token, coffre.read())
        assertEquals(mapOf("token" to token), prefs.valeurs)
        prefs.enPanne = false
        assertEquals(token, coffre.read())
        assertEquals(mapOf("tokenEncrypted" to chiffre(token)), prefs.valeurs)
        assertFalse(logs.joinToString("\n").contains(corps))
    }

    @Test
    fun une_valeur_chiffree_illisible_donne_un_token_vide() {
        prefs.valeurs["tokenEncrypted"] = chiffre(token)
        cipher.panneDechiffrement = panne()
        assertEquals("", coffre.read())
        verifieLogDEchec()
    }

    @Test
    fun si_le_chiffrement_echoue_a_l_enregistrement_aucun_token_n_est_conserve() {
        prefs.valeurs["token"] = ancienToken
        prefs.valeurs["tokenEncrypted"] = chiffre(ancienToken)
        cipher.panneChiffrement = panne()
        coffre.save(token)
        assertTrue(prefs.valeurs.isEmpty())
        assertEquals("", coffre.read())
        verifieJamaisEcritEnClair()
        verifieLogDEchec()
    }

    @Test
    fun les_operations_reussies_ne_journalisent_jamais_le_token() {
        prefs.valeurs["token"] = token
        coffre.read()
        coffre.save(token)
        coffre.read()
        assertFalse(logs.joinToString("\n").contains(corps))
    }
}
