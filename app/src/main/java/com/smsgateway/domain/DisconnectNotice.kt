package com.smsgateway.domain

enum class NoticeAction { SHOW, HIDE, KEEP }

/** Notification « passerelle deconnectee » : [NoticeAction.KEEP] evite le clignotement entre deux essais. */
fun disconnectNotice(state: AgentState): NoticeAction = when (state) {
    is AgentState.Reconnecting, is AgentState.Refused -> NoticeAction.SHOW
    AgentState.Connected, AgentState.Stopped -> NoticeAction.HIDE
    AgentState.Connecting -> NoticeAction.KEEP
}
