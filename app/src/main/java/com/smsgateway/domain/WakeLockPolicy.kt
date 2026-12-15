package com.smsgateway.domain

enum class WakeLockAction { HOLD, RELEASE }

/**
 * Wakelock partiel de l'agent (ADR 0016) : tenu tant que l'agent est actif, reconnexion comprise, car le
 * heartbeat et le délai de reconnexion ne courent pas processeur endormi. Relâché à l'arrêt et au refus
 * du backend (4001, 4003), donc jamais sans service au premier plan.
 */
fun wakeLockAction(state: AgentState): WakeLockAction = when (state) {
    AgentState.Connecting, AgentState.Connected, is AgentState.Reconnecting -> WakeLockAction.HOLD
    AgentState.Stopped, is AgentState.Refused -> WakeLockAction.RELEASE
}
