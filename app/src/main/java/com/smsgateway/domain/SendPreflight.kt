package com.smsgateway.domain

sealed interface Preflight {
    data class Ok(val e164: String, val text: String) : Preflight
    data class Rejected(val reason: FailureReason) : Preflight
}

// Contrôles avant tout appel SmsManager : numéro, message, permission, SIM (dans cet ordre).
fun preflight(number: String, message: String, permission: PermissionStatus, sim: SimStatus): Preflight {
    val phone = validatePhoneNumber(number)
    if (phone !is PhoneValidation.Valid) return Preflight.Rejected(FailureReason("INVALID_NUMBER"))
    val text = validateMessage(message)
    if (text !is MessageValidation.Valid) return Preflight.Rejected(FailureReason("EMPTY_MESSAGE"))
    if (permission != PermissionStatus.GRANTED) return Preflight.Rejected(FailureReason("PERMISSION_DENIED"))
    if (sim == SimStatus.ABSENT) return Preflight.Rejected(FailureReason("SIM_ABSENT"))
    return Preflight.Ok(phone.e164, text.text)
}

// Codes de SmsManager.RESULT_ERROR_* (code pur, sans Android).
fun failureFromResultCode(code: Int): FailureReason = FailureReason(
    when (code) {
        1 -> "GENERIC_FAILURE"
        2 -> "RADIO_OFF"
        3 -> "NULL_PDU"
        4 -> "NO_SERVICE"
        else -> "UNKNOWN_$code"
    },
)
