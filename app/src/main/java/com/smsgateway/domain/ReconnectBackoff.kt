package com.smsgateway.domain

/** Delais de reconnexion : exponentiels, bornes par [maxMillis]. */
class ReconnectBackoff(
    private val baseMillis: Long = 1_000,
    private val maxMillis: Long = 60_000,
) {
    private var next = minOf(baseMillis, maxMillis)

    fun nextDelayMillis(): Long {
        val delay = next
        // Comparaison avant doublement : pas de depassement de Long.
        next = if (delay > maxMillis / 2) maxMillis else delay * 2
        return delay
    }

    fun reset() {
        next = minOf(baseMillis, maxMillis)
    }
}
