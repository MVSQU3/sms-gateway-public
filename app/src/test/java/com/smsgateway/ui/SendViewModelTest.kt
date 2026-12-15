package com.smsgateway.ui

import com.smsgateway.domain.FailureReason
import com.smsgateway.domain.LogEntry
import com.smsgateway.domain.PermissionStatus
import com.smsgateway.domain.SegmentResult
import com.smsgateway.domain.SendStatus
import com.smsgateway.domain.SimStatus
import com.smsgateway.sms.SmsSender
import org.junit.Assert.assertEquals
import org.junit.Test

class SendViewModelTest {

    private class FakeSender : SmsSender {
        val calls = mutableListOf<Pair<String, String>>()
        val callbacks = mutableListOf<(List<SegmentResult>) -> Unit>()
        var closed = 0

        override fun segmentCount(text: String) = 1

        override fun send(e164: String, text: String, reference: String?, onUpdate: (List<SegmentResult>) -> Unit) {
            calls += e164 to text
            callbacks += onUpdate
        }

        override fun close() {
            closed++
        }

        fun update(segments: List<SegmentResult>) = callbacks.last().invoke(segments)
        fun complete(r: SegmentResult) = update(listOf(r))
    }

    private fun sentOnly() = SegmentResult(sent = true, delivered = false)
    private fun sentDelivered() = SegmentResult(sent = true, delivered = true)
    private fun pending() = SegmentResult(sent = false, delivered = false)

    private val sender = FakeSender()
    private var permission = PermissionStatus.GRANTED
    private var sim = SimStatus.READY
    private fun vm() = SendViewModel(sender, { permission }, { sim })

    private val number = "+2250700000000"

    private fun assertRejected(vm: SendViewModel, code: String) {
        assertEquals(SendUiState(SendStatus.FAILED, FailureReason(code), false), vm.state)
        assertEquals(0, sender.calls.size)
    }

    @Test
    fun numero_invalide_donne_failed_sans_appeler_le_sender() {
        val vm = vm()
        vm.submit("0700000000", "test")
        assertRejected(vm, "INVALID_NUMBER")
    }

    @Test
    fun message_vide_donne_failed_sans_appeler_le_sender() {
        val vm = vm()
        vm.submit(number, "")
        assertRejected(vm, "EMPTY_MESSAGE")
    }

    @Test
    fun permission_absente_donne_failed_sans_appeler_le_sender() {
        permission = PermissionStatus.DENIED
        val vm = vm()
        vm.submit(number, "test")
        assertRejected(vm, "PERMISSION_DENIED")
    }

    @Test
    fun sim_absente_donne_failed_sans_appeler_le_sender() {
        sim = SimStatus.ABSENT
        val vm = vm()
        vm.submit(number, "test")
        assertRejected(vm, "SIM_ABSENT")
    }

    @Test
    fun envoi_valide_appelle_le_sender_une_fois_et_passe_en_cours() {
        val vm = vm()
        vm.submit(number, "test")
        assertEquals(listOf(number to "test"), sender.calls)
        assertEquals(SendUiState(SendStatus.REQUESTED, null, true), vm.state)
    }

    @Test
    fun resultat_sent_donne_status_sent_et_fin_de_progression() {
        val vm = vm()
        vm.submit(number, "test")
        sender.complete(SegmentResult(sent = true, delivered = false))
        assertEquals(SendUiState(SendStatus.SENT, null, false), vm.state)
    }

    @Test
    fun resultat_en_echec_donne_failed_avec_le_motif() {
        val vm = vm()
        vm.submit(number, "test")
        sender.complete(SegmentResult(sent = false, delivered = false, failure = FailureReason("RADIO_OFF")))
        assertEquals(SendUiState(SendStatus.FAILED, FailureReason("RADIO_OFF"), false), vm.state)
    }

    @Test
    fun second_submit_pendant_envoi_est_ignore() {
        val vm = vm()
        vm.submit(number, "test")
        vm.submit(number, "autre")
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun aucun_renvoi_automatique_apres_echec() {
        val vm = vm()
        vm.submit(number, "test")
        sender.complete(SegmentResult(sent = false, delivered = false, failure = FailureReason("NO_SERVICE")))
        assertEquals(1, sender.calls.size)
    }

    @Test
    fun nouveau_submit_apres_resultat_est_permis() {
        val vm = vm()
        vm.submit(number, "test")
        sender.complete(SegmentResult(sent = true, delivered = false))
        vm.submit(number, "test")
        assertEquals(2, sender.calls.size)
        assertEquals(true, vm.state.inProgress)
    }

    @Test
    fun onState_est_notifie_a_chaque_changement_detat() {
        val vm = vm()
        val states = mutableListOf<SendUiState>()
        vm.onState = { states += it }
        vm.submit(number, "test")
        sender.complete(SegmentResult(sent = true, delivered = false))
        assertEquals(
            listOf(
                SendUiState(SendStatus.REQUESTED, null, true),
                SendUiState(SendStatus.SENT, null, false),
            ),
            states,
        )
    }

    @Test
    fun trois_segments_envoyes_sans_accuse_donnent_sent_et_fin_de_progression() {
        val vm = vm()
        vm.submit(number, "long")
        sender.update(listOf(sentOnly(), sentOnly(), sentOnly()))
        assertEquals(SendUiState(SendStatus.SENT, null, false), vm.state)
    }

    @Test
    fun un_segment_en_echec_sur_trois_donne_failed_avec_le_motif() {
        val vm = vm()
        vm.submit(number, "long")
        sender.update(
            listOf(sentOnly(), SegmentResult(false, false, FailureReason("GENERIC_FAILURE")), sentOnly()),
        )
        assertEquals(SendUiState(SendStatus.FAILED, FailureReason("GENERIC_FAILURE"), false), vm.state)
    }

    @Test
    fun deux_segments_sur_trois_envoyes_restent_en_cours() {
        val vm = vm()
        vm.submit(number, "long")
        sender.update(listOf(sentOnly(), sentOnly(), pending()))
        assertEquals(SendUiState(SendStatus.REQUESTED, null, true), vm.state)
    }

    @Test
    fun tous_segments_envoyes_et_livres_donnent_delivered() {
        val vm = vm()
        vm.submit(number, "long")
        sender.update(listOf(sentDelivered(), sentDelivered(), sentDelivered()))
        assertEquals(SendUiState(SendStatus.DELIVERED, null, false), vm.state)
    }

    @Test
    fun un_accuse_manquant_sur_trois_reste_sent_sans_erreur() {
        val vm = vm()
        vm.submit(number, "long")
        sender.update(listOf(sentDelivered(), sentDelivered(), sentOnly()))
        assertEquals(SendUiState(SendStatus.SENT, null, false), vm.state)
    }

    @Test
    fun accuse_tardif_apres_sent_passe_en_delivered_et_notifie() {
        val vm = vm()
        val states = mutableListOf<SendUiState>()
        vm.onState = { states += it }
        vm.submit(number, "long")
        sender.update(listOf(sentOnly(), sentOnly()))
        assertEquals(false, vm.state.inProgress)
        assertEquals(SendStatus.SENT, vm.state.status)
        sender.update(listOf(sentDelivered(), sentDelivered()))
        assertEquals(SendUiState(SendStatus.DELIVERED, null, false), vm.state)
        assertEquals(SendUiState(SendStatus.DELIVERED, null, false), states.last())
    }

    @Test
    fun mise_a_jour_dun_ancien_envoi_est_ignoree_apres_un_nouveau_submit() {
        val vm = vm()
        vm.submit(number, "premier")
        sender.update(listOf(sentOnly()))
        vm.submit(number, "second")
        val before = vm.state
        sender.callbacks[0].invoke(listOf(sentDelivered()))
        assertEquals(before, vm.state)
        assertEquals(SendUiState(SendStatus.REQUESTED, null, true), vm.state)
    }

    @Test
    fun onState_est_notifie_lors_dun_rejet() {
        val vm = vm()
        val states = mutableListOf<SendUiState>()
        vm.onState = { states += it }
        vm.submit("abc", "test")
        assertEquals(listOf(SendUiState(SendStatus.FAILED, FailureReason("INVALID_NUMBER"), false)), states)
    }

    private var clock = 1_000L
    private fun vmLog() = SendViewModel(sender, { permission }, { sim }, { clock })

    @Test
    fun un_nouveau_viewmodel_a_un_journal_vide() {
        assertEquals(emptyList<LogEntry>(), vmLog().log)
    }

    @Test
    fun envoi_accepte_ajoute_une_ligne_complete_avec_apercu_masque() {
        val vm = vmLog()
        vm.submit(number, "code 1234")
        assertEquals(
            listOf(LogEntry(number, 1_000L, "code ••••", SendStatus.REQUESTED, null)),
            vm.log,
        )
    }

    @Test
    fun la_ligne_passe_de_sent_a_delivered_sans_ajouter_de_ligne() {
        val vm = vmLog()
        vm.submit(number, "test")
        sender.update(listOf(sentOnly()))
        assertEquals(SendStatus.SENT, vm.log.single().status)
        sender.update(listOf(sentDelivered()))
        assertEquals(1, vm.log.size)
        assertEquals(SendStatus.DELIVERED, vm.log.single().status)
    }

    @Test
    fun motif_dechec_denvoi_est_journalise() {
        val vm = vmLog()
        vm.submit(number, "test")
        sender.complete(SegmentResult(sent = false, delivered = false, failure = FailureReason("RADIO_OFF")))
        assertEquals(SendStatus.FAILED, vm.log.single().status)
        assertEquals(FailureReason("RADIO_OFF"), vm.log.single().failure)
    }

    @Test
    fun rejet_preflight_est_journalise_avec_le_numero_saisi_et_le_motif() {
        val vm = vmLog()
        vm.submit("0700000000", "test 12")
        assertEquals(
            listOf(LogEntry("0700000000", 1_000L, "test ••", SendStatus.FAILED, FailureReason("INVALID_NUMBER"))),
            vm.log,
        )
    }

    @Test
    fun submit_ignore_pendant_un_envoi_najoute_aucune_ligne() {
        val vm = vmLog()
        vm.submit(number, "test")
        vm.submit(number, "autre")
        assertEquals(1, vm.log.size)
    }

    @Test
    fun journal_plus_recent_dabord_avec_lheure_de_chaque_envoi() {
        val vm = vmLog()
        vm.submit(number, "premier")
        sender.complete(sentOnly())
        clock = 2_000L
        vm.submit(number, "second")
        assertEquals(listOf(2_000L, 1_000L), vm.log.map { it.timestampMillis })
    }

    @Test
    fun mise_a_jour_tardive_dun_ancien_envoi_ne_modifie_pas_la_ligne_du_nouvel_envoi() {
        val vm = vmLog()
        vm.submit(number, "premier")
        sender.update(listOf(sentOnly()))
        vm.submit(number, "second")
        sender.callbacks[0].invoke(listOf(sentDelivered()))
        assertEquals(SendStatus.REQUESTED, vm.log[0].status)
        assertEquals(SendStatus.SENT, vm.log[1].status)
    }

    @Test
    fun accuse_tardif_apres_un_rejet_ne_modifie_ni_la_ligne_du_rejet_ni_letat() {
        val vm = vmLog()
        vm.submit(number, "premier")
        sender.update(listOf(sentOnly()))
        vm.submit("0700000000", "second")
        val rejected = vm.log[0]
        val stateAfterReject = vm.state
        sender.callbacks[0].invoke(listOf(sentDelivered()))
        assertEquals(rejected, vm.log[0])
        assertEquals(SendStatus.FAILED, vm.log[0].status)
        assertEquals(stateAfterReject, vm.state)
    }
}
