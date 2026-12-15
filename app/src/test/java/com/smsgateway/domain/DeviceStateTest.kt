package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class DeviceStateTest {

    @Test
    fun permission_accordee_avec_telephonie_est_GRANTED() {
        assertEquals(PermissionStatus.GRANTED, permissionStatus(granted = true, hasTelephony = true))
    }

    @Test
    fun permission_refusee_avec_telephonie_est_DENIED() {
        assertEquals(PermissionStatus.DENIED, permissionStatus(granted = false, hasTelephony = true))
    }

    @Test
    fun sans_telephonie_est_UNAVAILABLE_meme_si_permission_accordee() {
        assertEquals(PermissionStatus.UNAVAILABLE, permissionStatus(granted = true, hasTelephony = false))
    }

    @Test
    fun sans_telephonie_et_sans_permission_est_UNAVAILABLE() {
        assertEquals(PermissionStatus.UNAVAILABLE, permissionStatus(granted = false, hasTelephony = false))
    }

    @Test
    fun etat_sim_5_est_READY() {
        assertEquals(SimStatus.READY, simStatus(5))
    }

    @Test
    fun etat_sim_1_est_ABSENT() {
        assertEquals(SimStatus.ABSENT, simStatus(1))
    }

    @Test
    fun autres_etats_sim_connus_sont_OTHER() {
        for (state in listOf(0, 2, 3, 4, 6, 7, 8, 9)) {
            assertEquals("état SIM $state", SimStatus.OTHER, simStatus(state))
        }
    }

    @Test
    fun etats_sim_inconnus_sont_OTHER() {
        for (state in listOf(42, -1, 10, Int.MAX_VALUE, Int.MIN_VALUE)) {
            assertEquals("état SIM $state", SimStatus.OTHER, simStatus(state))
        }
    }
}
