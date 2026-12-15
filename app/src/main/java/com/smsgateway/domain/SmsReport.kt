package com.smsgateway.domain

import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

enum class SmsReportKind { SENT, DELIVERED }

/** Identité d'un accusé : un envoi, un type, un segment. Portée par le nom d'action du PendingIntent. */
data class SmsReportId(val sendId: String, val kind: SmsReportKind, val segment: Int)

private const val ACTION_PREFIX = "com.smsgateway.SMS_"

private val ACTION = Regex(
    Regex.escape(ACTION_PREFIX) + "(SENT|DELIVERED)\\.(${UUID_PATTERN.pattern})\\.(\\d{1,4})",
)

/** Aléatoire : jamais commun à deux senders ni réutilisé après un redémarrage (ADR 0014). */
fun newSendId(): String = UUID.randomUUID().toString()

fun SmsReportId.toAction(): String = "$ACTION_PREFIX$kind.$sendId.$segment"

/** null si l'action n'est pas celle d'un accusé SMS de l'application. */
fun parseSmsAction(action: String): SmsReportId? {
    val (kind, sendId, segment) = ACTION.matchEntire(action)?.destructured ?: return null
    return SmsReportId(sendId, SmsReportKind.valueOf(kind), segment.toInt())
}

/** Les envois encore suivis par ce processus. Sûr entre threads. */
class SmsReportRouter {
    private val listeners = ConcurrentHashMap<String, (SmsReportId, SegmentResult) -> Unit>()

    fun register(sendId: String, listener: (SmsReportId, SegmentResult) -> Unit) {
        listeners[sendId] = listener
    }

    fun unregister(sendId: String) {
        listeners.remove(sendId)
    }

    /** false si aucun envoi vivant ne correspond : l'accusé est orphelin. */
    fun deliver(id: SmsReportId, result: SegmentResult): Boolean {
        val listener = listeners[id.sendId] ?: return false
        listener(id, result)
        return true
    }
}
