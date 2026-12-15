package com.smsgateway.domain

/** `UNKNOWN` : résultat ambigu après la mort du processus (ADR 0012), jamais produit par un envoi. */
enum class SendStatus { REQUESTED, SENT, FAILED, DELIVERED, UNKNOWN }

data class FailureReason(val code: String)

data class SegmentResult(val sent: Boolean, val delivered: Boolean, val failure: FailureReason? = null)

data class AggregatedStatus(val status: SendStatus, val failure: FailureReason? = null)

object StatusAggregator {
    // SENT n'est pas livré (RG-04) : DELIVERED seulement si tous les segments ont un accusé.
    fun aggregate(segments: List<SegmentResult>): AggregatedStatus {
        segments.firstOrNull { it.failure != null }?.let {
            return AggregatedStatus(SendStatus.FAILED, it.failure)
        }
        return when {
            segments.isEmpty() -> AggregatedStatus(SendStatus.FAILED)
            segments.any { !it.sent } -> AggregatedStatus(SendStatus.REQUESTED)
            segments.all { it.delivered } -> AggregatedStatus(SendStatus.DELIVERED)
            else -> AggregatedStatus(SendStatus.SENT)
        }
    }
}
