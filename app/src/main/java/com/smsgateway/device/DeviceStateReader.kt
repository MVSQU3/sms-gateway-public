package com.smsgateway.device

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.telephony.TelephonyManager
import androidx.core.content.ContextCompat
import com.smsgateway.domain.PermissionStatus
import com.smsgateway.domain.SimStatus
import com.smsgateway.domain.permissionStatus
import com.smsgateway.domain.simStatus

// Lecture de l'état de l'appareil. SIM via simState, sans READ_PHONE_STATE (ADR 0003).
class DeviceStateReader(private val context: Context) {

    fun permission(): PermissionStatus {
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.SEND_SMS) ==
            PackageManager.PERMISSION_GRANTED
        val hasTelephony = context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
        return permissionStatus(granted, hasTelephony)
    }

    fun sim(): SimStatus {
        val telephony = context.getSystemService(TelephonyManager::class.java)
        return simStatus(telephony?.simState ?: TelephonyManager.SIM_STATE_UNKNOWN)
    }
}
