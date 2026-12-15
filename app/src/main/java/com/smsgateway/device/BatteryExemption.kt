package com.smsgateway.device

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings

/** Exemption d'optimisation de batterie (ADR 0013), demandée sur action de l'utilisateur seulement. */
class BatteryExemption(private val context: Context) {

    val granted: Boolean
        get() = context.getSystemService(PowerManager::class.java)
            .isIgnoringBatteryOptimizations(context.packageName)

    /** Dialogue direct d'Android ; la liste des réglages s'il est absent. false si rien ne s'ouvre. */
    // L'application n'est pas publiée sur Google Play, et sa fonction cœur dépend de l'exemption.
    @SuppressLint("BatteryLife")
    fun request(): Boolean = open(
        Intent(
            Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
            Uri.parse("package:${context.packageName}"),
        ),
    ) || openSettings()

    fun openSettings(): Boolean = open(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))

    private fun open(intent: Intent): Boolean =
        try {
            context.startActivity(intent)
            true
        } catch (_: ActivityNotFoundException) {
            false
        }
}
