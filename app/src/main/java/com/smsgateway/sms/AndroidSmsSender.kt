package com.smsgateway.sms

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.telephony.SmsManager
import com.smsgateway.domain.FailureReason
import com.smsgateway.domain.SegmentResult
import com.smsgateway.domain.SmsReportId
import com.smsgateway.domain.SmsReportKind
import com.smsgateway.domain.newSendId
import com.smsgateway.domain.toAction

// ADR 0004 et 0014 : PendingIntent explicites (un par segment) vers SmsStatusReceiver ; l'envoi est
// suivi tant qu'il n'est pas terminé. Jamais de contenu de message ni de numéro dans logcat.
// Les accusés sont traités sur le thread de [handler] (thread principal si null) : [send] doit être
// appelé depuis ce même thread.
class AndroidSmsSender(context: Context, private val handler: Handler? = null) : SmsSender {

    private val appContext = context.applicationContext
    private val smsManager: SmsManager? = appContext.getSystemService(SmsManager::class.java)
    private val active = mutableSetOf<String>()

    // Sans SmsManager, send échoue : la valeur ne sert qu'à laisser l'échec remonter.
    override fun segmentCount(text: String): Int = smsManager?.divideMessage(text)?.size ?: 1

    override fun send(e164: String, text: String, reference: String?, onUpdate: (List<SegmentResult>) -> Unit) {
        val manager = smsManager
        if (manager == null) {
            onUpdate(listOf(failed("NO_SMS_MANAGER")))
            return
        }
        val parts = manager.divideMessage(text)
        val count = parts.size
        val sendId = newSendId()
        val segments = MutableList(count) { SegmentResult(sent = false, delivered = false) }

        fun onReport(id: SmsReportId, result: SegmentResult) {
            // Accusé arrivé après la fin de l'envoi, ou rang hors de l'envoi.
            if (sendId !in active || id.segment >= count) return
            val current = segments[id.segment]
            segments[id.segment] = when {
                result.failure != null -> result
                else -> current.copy(
                    sent = current.sent || result.sent,
                    delivered = current.delivered || result.delivered,
                )
            }
            // Un échec fixe le statut global : les événements suivants ne changent rien.
            val failure = segments.any { it.failure != null }
            if (failure || segments.all { it.sent && it.delivered }) release(sendId)
            onUpdate(segments.toList())
        }

        active += sendId
        SmsReports.router.register(sendId) { id, result ->
            if (handler == null) onReport(id, result) else handler.post { onReport(id, result) }
        }

        fun intents(kind: SmsReportKind) = ArrayList(
            List(count) { pendingFor(SmsReportId(sendId, kind, it), count, reference) },
        )
        try {
            val sentIntents = intents(SmsReportKind.SENT)
            val deliveredIntents = intents(SmsReportKind.DELIVERED)
            if (count > 1) {
                manager.sendMultipartTextMessage(e164, null, parts, sentIntents, deliveredIntents)
            } else {
                manager.sendTextMessage(e164, null, text, sentIntents[0], deliveredIntents[0])
            }
        } catch (e: RuntimeException) {
            release(sendId)
            onUpdate(listOf(failed("SEND_EXCEPTION")))
        }
    }

    override fun close() {
        active.toList().forEach(::release)
    }

    private fun release(sendId: String) {
        if (active.remove(sendId)) SmsReports.router.unregister(sendId)
    }

    // Intent explicite vers notre receiver non exporté. L'action, unique, distingue les PendingIntent.
    // Ni numéro ni texte dans les extras.
    private fun pendingFor(id: SmsReportId, count: Int, reference: String?): PendingIntent {
        val intent = Intent(appContext, SmsStatusReceiver::class.java)
            .setAction(id.toAction())
            .putExtra(SmsStatusReceiver.EXTRA_SEGMENTS, count)
        if (reference != null) intent.putExtra(SmsStatusReceiver.EXTRA_REFERENCE, reference)
        // Le système ajoute le rapport de statut (pdu, format) à l'intent de livraison : il doit être mutable.
        val mutability = when (id.kind) {
            SmsReportKind.SENT -> PendingIntent.FLAG_IMMUTABLE
            SmsReportKind.DELIVERED -> PendingIntent.FLAG_MUTABLE
        }
        return PendingIntent.getBroadcast(appContext, id.segment, intent, mutability)
    }

    private fun failed(code: String) = SegmentResult(sent = false, delivered = false, failure = FailureReason(code))
}
