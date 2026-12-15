package com.smsgateway.domain

// RG-03 : aucun chiffre (OTP) en clair dans l'aperçu du journal ni dans logcat.
fun maskPreview(text: String): String = text.map { if (it.isDigit()) '•' else it }.joinToString("")
