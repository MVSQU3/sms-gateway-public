package com.smsgateway.domain

/** Préférences qui gardent le secret. */
interface SecretPrefs {
    fun read(key: String): String?

    /** Écriture atomique ; une valeur null supprime la clé. */
    fun write(values: Map<String, String?>): Boolean
}

/** Chiffrement du token ; les deux opérations lèvent une exception en cas d'échec. */
interface TokenCipher {
    fun encrypt(plain: String): String

    fun decrypt(encoded: String): String
}

private const val KEY_PLAIN = "token"
private const val KEY_ENCRYPTED = "tokenEncrypted"

/**
 * Token de l'agent, écrit seulement chiffré (#37). Un token en clair laissé par une version
 * précédente est migré à la première lecture. Ni le token ni le message d'une exception ne vont dans
 * [log].
 */
class TokenVault(
    private val prefs: SecretPrefs,
    private val cipher: TokenCipher,
    private val log: (String) -> Unit = {},
) {
    /** Chaîne vide si aucun token n'est enregistré ou s'il ne peut plus être déchiffré. */
    fun read(): String {
        val plain = prefs.read(KEY_PLAIN)
        if (plain != null) {
            // Chiffrement impossible : l'ancien token reste en place pour un nouvel essai.
            encrypted(plain)?.let { store(it) }
            return plain
        }
        val encoded = prefs.read(KEY_ENCRYPTED) ?: return ""
        return attempt("déchiffrement") { cipher.decrypt(encoded) }.orEmpty()
    }

    /**
     * Chiffrement impossible : le token n'est pas enregistré et l'ancien est retiré, pour qu'il ne
     * parte pas vers une autre adresse.
     */
    fun save(token: String) = store(encrypted(token))

    private fun store(encoded: String?) {
        if (!prefs.write(mapOf(KEY_ENCRYPTED to encoded, KEY_PLAIN to null))) {
            log("token : écriture impossible")
        }
    }

    private fun encrypted(plain: String) = attempt("chiffrement") { cipher.encrypt(plain) }

    private fun attempt(label: String, block: () -> String): String? = try {
        block()
    } catch (e: Exception) {
        log("token : échec du $label (${e.javaClass.simpleName})")
        null
    }
}
