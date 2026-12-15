package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class WakeLockPolicyTest {

    @Test
    fun le_wakelock_est_tenu_pendant_la_connexion_et_la_connexion_etablie() {
        assertEquals(WakeLockAction.HOLD, wakeLockAction(AgentState.Connecting))
        assertEquals(WakeLockAction.HOLD, wakeLockAction(AgentState.Connected))
    }

    // Sans lui, le délai de reconnexion (Handler.postDelayed) ne court pas processeur endormi (ADR 0016).
    @Test
    fun le_wakelock_est_tenu_pendant_la_reconnexion() {
        assertEquals(WakeLockAction.HOLD, wakeLockAction(AgentState.Reconnecting(30_000)))
    }

    @Test
    fun le_wakelock_est_relache_quand_l_agent_est_arrete() {
        assertEquals(WakeLockAction.RELEASE, wakeLockAction(AgentState.Stopped))
    }

    @Test
    fun le_wakelock_est_relache_quand_le_backend_refuse_la_connexion() {
        StopReason.values().forEach {
            assertEquals(it.name, WakeLockAction.RELEASE, wakeLockAction(AgentState.Refused(it)))
        }
    }
}
