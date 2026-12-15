package com.smsgateway.agent

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import com.smsgateway.domain.ActivationStore
import com.smsgateway.domain.SecretPrefs
import com.smsgateway.domain.TokenCipher
import com.smsgateway.domain.TokenVault
import com.smsgateway.domain.parsePrefixes

/**
 * Adresse, token et indicatifs autorisés saisis par l'utilisateur, dans les préférences privées de
 * l'application (`allowBackup="false"`). Le token n'y est écrit que chiffré (#37). Jamais dans le
 * dépôt ni dans l'APK.
 */
class AgentConfigStore(
    context: Context,
    prefsName: String = "agent",
    private val cipher: TokenCipher = KeystoreTokenCipher(),
) : ActivationStore {
    private val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)

    val url: String get() = prefs.getString(KEY_URL, "").orEmpty()
    val token: String get() = vault().read()

    /** Vide (rien d'enregistré ou valeur illisible) : l'agent refuse tout envoi (ADR 0009). */
    val allowedPrefixes: List<String>
        get() = parsePrefixes(prefs.getString(KEY_PREFIXES, "").orEmpty()).orEmpty()

    /** L'adresse et le token partent dans la même écriture : jamais l'un sans l'autre. */
    fun save(url: String, token: String) = vault(mapOf(KEY_URL to url)).save(token)

    fun saveAllowedPrefixes(prefixes: List<String>) {
        prefs.edit().putString(KEY_PREFIXES, prefixes.joinToString(" ")).apply()
    }

    // commit : un « Déconnecter » doit survivre à un redémarrage immédiat.
    override var agentEnabled: Boolean
        get() = prefs.getBoolean(KEY_ENABLED, false)
        set(value) {
            prefs.edit().putBoolean(KEY_ENABLED, value).commit()
        }

    override var startFailed: Boolean
        get() = prefs.getBoolean(KEY_START_FAILED, false)
        set(value) {
            prefs.edit().putBoolean(KEY_START_FAILED, value).commit()
        }

    private fun vault(alsoWrite: Map<String, String> = emptyMap()) =
        TokenVault(PrefsSecrets(prefs, alsoWrite), cipher) { Log.w("Agent", it) }

    private class PrefsSecrets(
        private val prefs: SharedPreferences,
        private val alsoWrite: Map<String, String>,
    ) : SecretPrefs {
        override fun read(key: String): String? = prefs.getString(key, null)

        override fun write(values: Map<String, String?>): Boolean {
            val editor = prefs.edit()
            // putString(clé, null) supprime la clé.
            (alsoWrite + values).forEach { (key, value) -> editor.putString(key, value) }
            return editor.commit()
        }
    }

    private companion object {
        const val KEY_URL = "url"
        const val KEY_PREFIXES = "allowedPrefixes"
        const val KEY_ENABLED = "enabled"
        const val KEY_START_FAILED = "startFailed"
    }
}
