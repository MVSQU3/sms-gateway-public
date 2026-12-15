package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class SendPreflightTest {

    private val number = "+2250700000000"

    private fun pre(
        n: String = number,
        m: String = "test",
        p: PermissionStatus = PermissionStatus.GRANTED,
        s: SimStatus = SimStatus.READY,
    ) = preflight(n, m, p, s)

    private fun rejected(code: String) = Preflight.Rejected(FailureReason(code))

    @Test
    fun tout_est_bon_donne_ok_avec_numero_et_texte() {
        assertEquals(Preflight.Ok("+2250700000000", "test"), pre())
    }

    @Test
    fun numero_sans_plus_est_rejete() {
        assertEquals(rejected("INVALID_NUMBER"), pre(n = "2250700000000"))
    }

    @Test
    fun numero_trop_court_est_rejete() {
        assertEquals(rejected("INVALID_NUMBER"), pre(n = "+1234567"))
    }

    @Test
    fun numero_vide_est_rejete() {
        assertEquals(rejected("INVALID_NUMBER"), pre(n = ""))
    }

    @Test
    fun message_vide_est_rejete() {
        assertEquals(rejected("EMPTY_MESSAGE"), pre(m = ""))
    }

    @Test
    fun message_blanc_est_rejete() {
        assertEquals(rejected("EMPTY_MESSAGE"), pre(m = "   "))
    }

    @Test
    fun permission_refusee_est_rejetee() {
        assertEquals(rejected("PERMISSION_DENIED"), pre(p = PermissionStatus.DENIED))
    }

    @Test
    fun permission_indisponible_est_rejetee() {
        assertEquals(rejected("PERMISSION_DENIED"), pre(p = PermissionStatus.UNAVAILABLE))
    }

    @Test
    fun sim_absente_est_rejetee() {
        assertEquals(rejected("SIM_ABSENT"), pre(s = SimStatus.ABSENT))
    }

    @Test
    fun sim_autre_etat_passe() {
        assertEquals(Preflight.Ok(number, "test"), pre(s = SimStatus.OTHER))
    }

    @Test
    fun numero_invalide_prime_sur_message_vide_permission_et_sim() {
        assertEquals(
            rejected("INVALID_NUMBER"),
            pre(n = "abc", m = "", p = PermissionStatus.DENIED, s = SimStatus.ABSENT),
        )
    }

    @Test
    fun message_vide_prime_sur_permission_et_sim() {
        assertEquals(
            rejected("EMPTY_MESSAGE"),
            pre(m = "", p = PermissionStatus.DENIED, s = SimStatus.ABSENT),
        )
    }

    @Test
    fun permission_prime_sur_sim() {
        assertEquals(
            rejected("PERMISSION_DENIED"),
            pre(p = PermissionStatus.DENIED, s = SimStatus.ABSENT),
        )
    }

    @Test
    fun code_1_donne_generic_failure() {
        assertEquals(FailureReason("GENERIC_FAILURE"), failureFromResultCode(1))
    }

    @Test
    fun code_2_donne_radio_off() {
        assertEquals(FailureReason("RADIO_OFF"), failureFromResultCode(2))
    }

    @Test
    fun code_3_donne_null_pdu() {
        assertEquals(FailureReason("NULL_PDU"), failureFromResultCode(3))
    }

    @Test
    fun code_4_donne_no_service() {
        assertEquals(FailureReason("NO_SERVICE"), failureFromResultCode(4))
    }

    @Test
    fun code_inconnu_donne_unknown_avec_le_code() {
        assertEquals(FailureReason("UNKNOWN_99"), failureFromResultCode(99))
    }
}
