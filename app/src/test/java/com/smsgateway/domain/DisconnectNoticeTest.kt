package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class DisconnectNoticeTest {

    @Test
    fun la_notification_est_visible_pendant_la_reconnexion() {
        assertEquals(NoticeAction.SHOW, disconnectNotice(AgentState.Reconnecting(1_000)))
    }

    @Test
    fun la_notification_est_visible_quand_la_connexion_est_refusee() {
        StopReason.values().forEach {
            assertEquals(it.name, NoticeAction.SHOW, disconnectNotice(AgentState.Refused(it)))
        }
    }

    @Test
    fun la_notification_est_masquee_quand_la_passerelle_est_connectee() {
        assertEquals(NoticeAction.HIDE, disconnectNotice(AgentState.Connected))
    }

    @Test
    fun la_notification_est_masquee_quand_la_passerelle_est_arretee() {
        assertEquals(NoticeAction.HIDE, disconnectNotice(AgentState.Stopped))
    }

    @Test
    fun la_tentative_de_connexion_ne_fait_pas_clignoter_la_notification() {
        assertEquals(NoticeAction.KEEP, disconnectNotice(AgentState.Connecting))
    }
}
