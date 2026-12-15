package com.smsgateway.agent

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.smsgateway.domain.TokenCipher
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.security.GeneralSecurityException
import java.security.KeyStore

@RunWith(AndroidJUnit4::class)
class AgentConfigStoreTest {

    // Jamais "agent" ni l'alias par défaut : ce sont les données réelles de l'agent installé.
    private val nom = "agent-test"
    private val alias = "agent-config-test"
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private val corps = "Ab0-_".repeat(8) + "xyz"
    private val token = "smsgw_agent_$corps"
    private val url = "ws://hote:3000/agent/ws"

    private val prefs get() = context.getSharedPreferences(nom, Context.MODE_PRIVATE)

    private fun store(cipher: TokenCipher = KeystoreTokenCipher(alias)) = AgentConfigStore(context, nom, cipher)

    @Before
    @After
    fun nettoyer() {
        context.deleteSharedPreferences(nom)
        KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(alias)
    }

    private fun verifieAucunTokenEnClair() {
        assertFalse(prefs.contains("token"))
        assertFalse(prefs.all.values.any { it.toString().contains(corps) })
    }

    @Test
    fun un_token_en_clair_existant_est_lu_puis_remplace_par_sa_version_chiffree() {
        prefs.edit().putString("url", url).putString("token", token).commit()
        assertEquals(token, store().token)
        verifieAucunTokenEnClair()
        assertEquals(token, store().token)
        assertEquals(url, store().url)
    }

    @Test
    fun l_enregistrement_n_ecrit_jamais_le_token_en_clair() {
        store().save(url, token)
        verifieAucunTokenEnClair()
        assertEquals(token, store().token)
        assertEquals(url, store().url)
    }

    @Test
    fun si_le_chiffrement_echoue_ni_le_nouveau_ni_l_ancien_token_ne_restent() {
        store().save(url, token)
        val enPanne = object : TokenCipher {
            override fun encrypt(plain: String): String = throw GeneralSecurityException()
            override fun decrypt(encoded: String): String = throw GeneralSecurityException()
        }
        store(enPanne).save(url, token)
        verifieAucunTokenEnClair()
        assertEquals("", store().token)
    }

    @Test
    fun l_activation_et_l_echec_de_demarrage_sont_faux_par_defaut_puis_persistes() {
        assertFalse(store().agentEnabled)
        assertFalse(store().startFailed)
        store().agentEnabled = true
        store().startFailed = true
        assertEquals(true, store().agentEnabled)
        assertEquals(true, store().startFailed)
    }
}
