package com.smsgateway.agent

import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.util.Log
import com.smsgateway.R
import com.smsgateway.domain.AgentActivation
import com.smsgateway.domain.AgentConnection
import com.smsgateway.domain.AgentState
import com.smsgateway.domain.Cancellable
import com.smsgateway.domain.EndpointError
import com.smsgateway.domain.EndpointResult
import com.smsgateway.domain.NoticeAction
import com.smsgateway.device.DeviceStateReader
import com.smsgateway.domain.Scheduler
import com.smsgateway.domain.SegmentResult
import com.smsgateway.domain.SendLimits
import com.smsgateway.domain.StopReason
import com.smsgateway.domain.TaskRunner
import com.smsgateway.sms.AndroidSmsSender
import com.smsgateway.storage.RoomTaskStore
import com.smsgateway.storage.TaskDatabase
import com.smsgateway.domain.disconnectNotice
import com.smsgateway.domain.parseAgentEndpoint
import com.smsgateway.domain.parsePrefixes

/**
 * Connexion de l'agent et exécution de ses tâches. Le service au premier plan ([AgentService]) tient
 * le processus en vie écran éteint ; il est démarré par [connect] et arrêté avec la connexion.
 * À appeler depuis le thread principal.
 */
class AgentController(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val store = AgentConfigStore(context)
    private val notifier = DisconnectNotifier(context)

    private val scheduler = Scheduler { delayMillis, action ->
        val task = Runnable { action() }
        main.postDelayed(task, delayMillis)
        Cancellable { main.removeCallbacks(task) }
    }

    private val connection = AgentConnection(
        OkHttpAgentTransport(),
        scheduler,
        log = { Log.i("Agent", it) },
    )

    var state: AgentState = AgentState.Stopped
        private set

    var onState: ((AgentState) -> Unit)? = null

    /** Changement d'adresse abandonné faute d'avoir pu détacher les anciennes tâches. */
    var onSwitchFailed: (() -> Unit)? = null

    val savedUrl: String get() = store.url
    val hasToken: Boolean get() = store.token.isNotEmpty()
    val allowedPrefixes: List<String> get() = store.allowedPrefixes

    /** L'utilisateur a activé l'agent : il reprendra au démarrage du téléphone (#38). */
    val agentEnabled: Boolean get() = store.agentEnabled

    /** Le dernier démarrage de l'agent a échoué (#38). */
    val startFailed: Boolean get() = store.startFailed

    private val serviceNotice = ServiceNotification(context)
    private val wakeLock = AgentWakeLock(context)

    // Room interdit la base sur le thread principal : trames, envois et accusés SMS de l'agent passent
    // tous par ce seul thread, dans l'ordre. Un seul AndroidSmsSender d'agent pour tout le processus.
    private val worker = Handler(HandlerThread("agent-tasks").apply { start() }.looper)
    private val deviceReader = DeviceStateReader(context)
    private val runner = TaskRunner(
        AndroidSmsSender(context, worker),
        { deviceReader.permission() },
        { deviceReader.sim() },
        { connection.send(it) },
        RoomTaskStore(TaskDatabase.open(context)),
        { SendLimits(store.allowedPrefixes) }, // relu à chaque tâche
        { Log.i("Agent", it) },
    )

    private val activation = AgentActivation(
        store,
        startService = { AgentService.start(context) },
        startConnection = { connection.start(it) },
        stopConnection = { connection.stop() },
        log = { Log.i("Agent", it) },
    )

    private val backendSwitch = activation.userConnections(
        savedUrl = { store.url },
        // Après les trames déjà en file : aucune tâche de l'ancien backend n'échappe au détachement.
        detach = { done ->
            worker.post {
                val detached = runner.detach()
                main.post { done(detached) }
            }
        },
        save = { store.save(it.url, it.token) },
        onFailure = { onSwitchFailed?.invoke() },
    )

    init {
        notifier.hide() // reste d'un processus précédent
        // Les événements arrivent des threads d'OkHttp ; chaque file (interface, tâches) garde leur ordre.
        connection.onState = { newState -> main.post { apply(newState) } }
        connection.onFrame = { text -> worker.post { if (isRunning()) runner.onFrame(text) } }
        connection.onOpened = { worker.post { if (isRunning()) runner.onConnected() } }
    }

    // Après « Déconnecter » ou un refus, une trame déjà postée ne doit plus déclencher d'envoi.
    private fun isRunning() = connection.state.let { it != AgentState.Stopped && it !is AgentState.Refused }

    /** Un token vide réutilise celui déjà enregistré. Renvoie l'erreur de saisie, le cas échéant. */
    fun connect(url: String, token: String): EndpointError? =
        when (val result = parseAgentEndpoint(url, token.ifBlank { store.token })) {
            is EndpointResult.Invalid -> result.error
            is EndpointResult.Ok -> {
                backendSwitch.connect(result.endpoint)
                null
            }
        }

    fun disconnect() {
        backendSwitch.cancel()
        activation.userStopped()
        connection.stop()
    }

    /** Diffusion reçue par [BootReceiver] : reprend la connexion si l'utilisateur l'avait activée (#38). */
    fun onBroadcast(action: String?) = activation.resume(action, store.url, store.token)

    /** [AgentService] n'a pas pu passer au premier plan. */
    fun onServiceRefused() = activation.serviceRefused()

    /** false si la saisie est invalide : l'ancienne liste reste. Aucune trame du backend n'y touche. */
    fun saveAllowedPrefixes(input: String): Boolean {
        val prefixes = parsePrefixes(input) ?: return false
        store.saveAllowedPrefixes(prefixes)
        return true
    }

    /**
     * Accusé d'un envoi que le processus ne suit plus (ADR 0014) : enregistré même agent déconnecté,
     * puis remonté à la connexion. [done] est appelé une fois l'accusé traité.
     */
    fun onLateReport(taskId: String, segmentCount: Int, result: SegmentResult, done: () -> Unit) {
        worker.post {
            try {
                runner.onLateReport(taskId, segmentCount, result)
            } finally {
                done()
            }
        }
    }

    /** Réaffiche la notification, par exemple après l'accord de la permission. */
    fun refreshNotice() = updateNotice(state)

    fun describe(state: AgentState): String = context.getString(
        when (state) {
            AgentState.Stopped -> R.string.agent_stopped
            AgentState.Connecting -> R.string.agent_connecting
            AgentState.Connected -> R.string.agent_connected
            is AgentState.Reconnecting -> R.string.agent_reconnecting
            is AgentState.Refused -> when (state.reason) {
                StopReason.UNAUTHORIZED -> R.string.agent_unauthorized
                StopReason.REVOKED -> R.string.agent_revoked
                StopReason.REPLACED -> R.string.agent_replaced
            }
        },
    )

    private fun apply(newState: AgentState) {
        state = newState
        wakeLock.update(newState) // ADR 0016 : processeur éveillé tant que l'agent est actif
        // Un refus déjà dépassé par un nouveau « Connecter » ne doit pas désactiver l'agent.
        if (newState is AgentState.Refused && connection.state == newState) activation.refused(newState.reason)
        if (newState == AgentState.Stopped || newState is AgentState.Refused) {
            AgentService.stop(context)
            serviceNotice.cancel() // postée avant un refus de premier plan, elle resterait orpheline
        } else {
            serviceNotice.update(describe(newState))
        }
        updateNotice(newState)
        onState?.invoke(newState)
    }

    private fun updateNotice(state: AgentState) {
        when (disconnectNotice(state)) {
            NoticeAction.SHOW -> notifier.show(describe(state))
            NoticeAction.HIDE -> notifier.hide()
            NoticeAction.KEEP -> Unit
        }
    }
}
