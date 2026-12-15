package com.smsgateway.agent

import android.content.Context
import android.os.PowerManager
import com.smsgateway.domain.AgentState
import com.smsgateway.domain.WakeLockAction
import com.smsgateway.domain.wakeLockAction

/** Wakelock partiel de l'agent (ADR 0016). À appeler depuis le thread principal. */
class AgentWakeLock(context: Context) {
    // Le nom du wakelock ne contient ni numéro ni contenu de message.
    private val lock = context.getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "smsgateway:agent")
        .apply { setReferenceCounted(false) }

    fun update(state: AgentState) {
        when (wakeLockAction(state)) {
            WakeLockAction.HOLD -> if (!lock.isHeld) lock.acquire()
            WakeLockAction.RELEASE -> if (lock.isHeld) lock.release()
        }
    }
}
