package com.smsgateway.sms

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.telephony.SmsMessage
import com.smsgateway.agent.SmsGatewayApp
import com.smsgateway.domain.SegmentResult
import com.smsgateway.domain.SmsReportId
import com.smsgateway.domain.SmsReportKind
import com.smsgateway.domain.SmsReportRouter
import com.smsgateway.domain.failureFromResultCode
import com.smsgateway.domain.parseSmsAction

/** Les envois suivis par ce processus, tous senders confondus. */
internal object SmsReports {
    val router = SmsReportRouter()
}

/**
 * Accusés SMS (ADR 0014), déclaré au manifeste et non exporté : le système relance le processus pour
 * un accusé arrivé après sa mort. Un envoi encore suivi le reçoit ; sinon, un envoi de l'agent
 * (référence = `taskId`) est rattaché à sa tâche, et un envoi de l'interface est ignoré.
 */
class SmsStatusReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        val id = parseSmsAction(intent.action ?: return) ?: return
        val result = when (id.kind) {
            SmsReportKind.SENT -> sentResult(resultCode)
            SmsReportKind.DELIVERED -> SegmentResult(sent = false, delivered = isDelivered(intent))
        }
        if (SmsReports.router.deliver(id, result)) return
        val reference = intent.getStringExtra(EXTRA_REFERENCE) ?: return
        val segments = intent.getIntExtra(EXTRA_SEGMENTS, 0)
        if (segments < 1) return
        val agent = (context.applicationContext as SmsGatewayApp).agent
        // Le processus ne doit pas être arrêté avant l'écriture en base.
        val pending = goAsync()
        agent.onLateReport(reference, segments, result) { pending.finish() }
    }

    private fun sentResult(code: Int) =
        if (code == Activity.RESULT_OK) {
            SegmentResult(sent = true, delivered = false)
        } else {
            SegmentResult(sent = false, delivered = false, failure = failureFromResultCode(code))
        }

    // Un accusé n'est « livré » que si le rapport de statut le dit (statut 0 = complet).
    // Rapport illisible ou en erreur : le segment reste SENT, sans erreur (RG-04).
    private fun isDelivered(intent: Intent): Boolean {
        val pdu = intent.getByteArrayExtra("pdu") ?: return false
        val format = intent.getStringExtra("format")
        return try {
            SmsMessage.createFromPdu(pdu, format)?.status == 0
        } catch (e: RuntimeException) {
            false
        }
    }

    internal companion object {
        const val EXTRA_REFERENCE = "com.smsgateway.REFERENCE"
        const val EXTRA_SEGMENTS = "com.smsgateway.SEGMENTS"
    }
}
