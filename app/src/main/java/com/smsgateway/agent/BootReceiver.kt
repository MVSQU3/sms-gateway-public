package com.smsgateway.agent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Fin du démarrage du téléphone, donc après le premier déverrouillage (#38, ADR 0013). La décision
 * revient à `AgentActivation` : rien ne démarre si l'utilisateur n'avait pas activé l'agent. Le
 * service est demandé pendant `onReceive`, seul moment où Android l'autorise depuis l'arrière-plan.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        (context.applicationContext as SmsGatewayApp).agent.onBroadcast(intent.action)
    }
}
