package com.smsgateway.agent

import android.Manifest
import android.app.ForegroundServiceStartNotAllowedException
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.smsgateway.R
import com.smsgateway.ui.MainActivity

private const val CHANNEL_ID = "agent_service"
private const val NOTIFICATION_ID = 2

/**
 * Service au premier plan (ADR 0010) : il tient le processus en vie pour que la connexion et les
 * envois continuent écran éteint. La connexion elle-même reste dans [AgentController]. Démarré par
 * l'utilisateur depuis l'activité, ou au démarrage de l'appareil s'il l'avait activé (ADR 0013), et
 * non relancé après une mort du processus.
 */
class AgentService : Service() {

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val agent = (application as SmsGatewayApp).agent
        try {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                ServiceNotification(this).build(agent.describe(agent.state)),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } catch (_: ForegroundServiceStartNotAllowedException) {
            agent.onServiceRefused()
            stopSelf()
        }
        return START_NOT_STICKY
    }

    companion object {
        /** false si Android refuse le démarrage depuis l'arrière-plan : aucun contournement (RG-02). */
        fun start(context: Context): Boolean =
            try {
                ContextCompat.startForegroundService(context, Intent(context, AgentService::class.java))
                true
            } catch (_: ForegroundServiceStartNotAllowedException) {
                false
            }

        fun stop(context: Context) {
            context.stopService(Intent(context, AgentService::class.java))
        }
    }
}

/** Notification permanente du service : l'état de la connexion. Sans la permission, elle est masquée. */
class ServiceNotification(private val context: Context) {

    fun build(text: String) = run {
        NotificationManagerCompat.from(context).createNotificationChannel(
            NotificationChannel(
                CHANNEL_ID,
                context.getString(R.string.agent_service_channel),
                NotificationManager.IMPORTANCE_LOW,
            ),
        )
        val open = PendingIntent.getActivity(
            context,
            0,
            Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle(context.getString(R.string.agent_service_title))
            .setContentText(text)
            .setContentIntent(open)
            .setOnlyAlertOnce(true)
            .setOngoing(true)
            .build()
    }

    fun cancel() = NotificationManagerCompat.from(context).cancel(NOTIFICATION_ID)

    /** Met à jour le texte ; à n'appeler que service démarré, sinon la notification resterait orpheline. */
    fun update(text: String) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        NotificationManagerCompat.from(context).notify(NOTIFICATION_ID, build(text))
    }
}
