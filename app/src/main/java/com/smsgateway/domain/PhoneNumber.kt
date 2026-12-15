package com.smsgateway.domain

sealed interface PhoneValidation {
    data class Valid(val e164: String) : PhoneValidation
    data class Invalid(val reason: String) : PhoneValidation
}

// RG-01 : '+' suivi de 8 à 15 chiffres, premier chiffre non nul. Aucune normalisation de l'entrée.
private val E164 = Regex("""\+[1-9][0-9]{7,14}""")

fun validatePhoneNumber(input: String): PhoneValidation =
    if (E164.matches(input)) PhoneValidation.Valid(input)
    else PhoneValidation.Invalid("Numéro hors format E.164 : « + » suivi de 8 à 15 chiffres")
