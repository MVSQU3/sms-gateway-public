package com.smsgateway.sms

import com.smsgateway.domain.SegmentResult

// Frontière avec SmsManager (ADR 0002). Un appel à send = un seul envoi, jamais de renvoi.
interface SmsSender {
    // onUpdate reçoit, sur le thread du sender (principal pour l'interface), la liste complète des
    // segments à chaque événement (SENT ou accusé d'un segment, ou échec). Il peut être appelé
    // plusieurs fois.
    // reference : identifiant de la tâche, porté par les accusés pour les rattacher après la mort du
    // processus ; null pour un envoi de l'interface.
    fun send(e164: String, text: String, reference: String? = null, onUpdate: (List<SegmentResult>) -> Unit)

    // Nombre de SMS que send émettrait pour ce texte ; rien n'est envoyé.
    fun segmentCount(text: String): Int

    fun close()
}
