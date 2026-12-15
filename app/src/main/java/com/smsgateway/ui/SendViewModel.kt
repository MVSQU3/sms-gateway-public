package com.smsgateway.ui

import androidx.lifecycle.ViewModel
import com.smsgateway.domain.FailureReason
import com.smsgateway.domain.LogEntry
import com.smsgateway.domain.PermissionStatus
import com.smsgateway.domain.Preflight
import com.smsgateway.domain.SendLog
import com.smsgateway.domain.SendStatus
import com.smsgateway.domain.SimStatus
import com.smsgateway.domain.StatusAggregator
import com.smsgateway.domain.preflight
import com.smsgateway.sms.SmsSender

data class SendUiState(
    val status: SendStatus? = null,
    val failure: FailureReason? = null,
    val inProgress: Boolean = false,
)

class SendViewModel(
    private val sender: SmsSender,
    private val permission: () -> PermissionStatus,
    private val sim: () -> SimStatus,
    private val now: () -> Long = { System.currentTimeMillis() },
) : ViewModel() {

    var state: SendUiState = SendUiState()
        private set

    private val sendLog = SendLog()
    val log: List<LogEntry> get() = sendLog.entries

    var onState: ((SendUiState) -> Unit)? = null

    // Jeton par envoi : les mises à jour d'un ancien envoi (accusé tardif) sont ignorées.
    private var sendToken = 0

    // Un seul envoi à la fois, jamais de renvoi automatique : chaque appel de submit est un clic.
    fun submit(number: String, message: String) {
        if (state.inProgress) return
        when (val check = preflight(number, message, permission(), sim())) {
            is Preflight.Rejected -> {
                sendToken++ // invalide les accusés tardifs de l'envoi précédent
                sendLog.add(number, message, now(), SendStatus.FAILED, check.reason)
                update(SendUiState(SendStatus.FAILED, check.reason, false))
            }
            is Preflight.Ok -> {
                sendLog.add(number, message, now(), SendStatus.REQUESTED)
                update(SendUiState(SendStatus.REQUESTED, null, true))
                val token = ++sendToken
                sender.send(check.e164, check.text) { segments ->
                    if (token != sendToken) return@send
                    val aggregated = StatusAggregator.aggregate(segments)
                    sendLog.updateLast(aggregated.status, aggregated.failure)
                    update(
                        SendUiState(
                            aggregated.status,
                            aggregated.failure,
                            aggregated.status == SendStatus.REQUESTED,
                        ),
                    )
                }
            }
        }
    }

    private fun update(newState: SendUiState) {
        state = newState
        onState?.invoke(newState)
    }

    override fun onCleared() {
        sender.close()
    }
}
