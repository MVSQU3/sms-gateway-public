package com.smsgateway.domain

// Code pur : aucune dépendance Android dans ce package (ADR 0002).

enum class PermissionStatus { GRANTED, DENIED, UNAVAILABLE }

enum class SimStatus { READY, ABSENT, OTHER }

// Valeurs de TelephonyManager.SIM_STATE_* (ADR 0003).
private const val SIM_STATE_ABSENT = 1
private const val SIM_STATE_READY = 5

fun permissionStatus(granted: Boolean, hasTelephony: Boolean): PermissionStatus = when {
    !hasTelephony -> PermissionStatus.UNAVAILABLE
    granted -> PermissionStatus.GRANTED
    else -> PermissionStatus.DENIED
}

fun simStatus(simState: Int): SimStatus = when (simState) {
    SIM_STATE_READY -> SimStatus.READY
    SIM_STATE_ABSENT -> SimStatus.ABSENT
    else -> SimStatus.OTHER
}
