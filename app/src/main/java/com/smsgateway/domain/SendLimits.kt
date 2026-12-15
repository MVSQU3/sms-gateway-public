package com.smsgateway.domain

const val RATE_WINDOW_MILLIS = 60_000L
const val QUOTA_WINDOW_MILLIS = 24L * 60 * 60 * 1000

/**
 * Limites propres à l'agent, indépendantes du backend (ADR 0009, complément #36), comptées en
 * segments sur des fenêtres glissantes. Sans indicatif autorisé, tout est refusé. Le débit reste sous
 * la limite par défaut d'Android 12 (30 par minute) et au-dessus des 24 segments d'un texte ordinaire
 * de 1 600 caractères.
 */
data class SendLimits(
    val allowedPrefixes: List<String> = emptyList(),
    val maxPerMinute: Int = 25,
    val maxPerDay: Int = 200,
)

private val PREFIX = Regex("""\+[1-9][0-9]{0,14}""")
private val SEPARATORS = Regex("""[,\s]+""")

/** Les indicatifs saisis (virgules ou espaces), ou null si une seule entrée est invalide. */
fun parsePrefixes(input: String): List<String>? {
    val entries = input.split(SEPARATORS).filter { it.isNotEmpty() }
    return if (entries.all(PREFIX::matches)) entries.distinct() else null
}

/** Le motif du refus (ADR 0009), ou null si l'envoi de [segments] segments vers [to] est permis. */
fun limitRefusal(to: String, segments: Int, history: List<TaskRecord>, now: Long, limits: SendLimits): String? {
    // Un envoi daté du futur (horloge reculée) compte encore.
    fun exceeds(windowMillis: Long, max: Int): Boolean {
        val recent = history.filter { it.sendingAt != null && it.sendingAt > now - windowMillis }
        return recent.sumOf { it.segments } + segments > max
    }
    return when {
        limits.allowedPrefixes.none { to.startsWith(it) } -> "PREFIX_NOT_ALLOWED"
        exceeds(QUOTA_WINDOW_MILLIS, limits.maxPerDay) -> "AGENT_DAILY_QUOTA"
        exceeds(RATE_WINDOW_MILLIS, limits.maxPerMinute) -> "AGENT_RATE_LIMIT"
        else -> null
    }
}
