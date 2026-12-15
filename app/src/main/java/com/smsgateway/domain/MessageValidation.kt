package com.smsgateway.domain

sealed interface MessageValidation {
    data class Valid(val text: String) : MessageValidation
    data object Empty : MessageValidation
}

fun validateMessage(input: String): MessageValidation =
    if (input.isBlank()) MessageValidation.Empty else MessageValidation.Valid(input)
