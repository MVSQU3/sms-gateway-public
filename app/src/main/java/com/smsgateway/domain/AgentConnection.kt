package com.smsgateway.domain

interface AgentSocket {
    fun send(text: String): Boolean

    fun close()
}

interface AgentSocketListener {
    fun onOpen()

    fun onMessage(text: String)

    fun onClosed(code: Int)

    fun onFailure(httpStatus: Int?)
}

/** L'adaptateur met le token dans l'en-tete Authorization, jamais dans l'URL. */
fun interface AgentTransport {
    fun connect(url: String, token: String, listener: AgentSocketListener): AgentSocket
}

fun interface Cancellable {
    fun cancel()
}

fun interface Scheduler {
    fun schedule(delayMillis: Long, action: () -> Unit): Cancellable
}

enum class StopReason { UNAUTHORIZED, REVOKED, REPLACED }

sealed interface AgentState {
    data object Stopped : AgentState

    data object Connecting : AgentState

    data object Connected : AgentState

    data class Reconnecting(val delayMillis: Long) : AgentState

    data class Refused(val reason: StopReason) : AgentState
}

/**
 * Connexion de l'agent au backend (ADR 0009) : heartbeat, reconnexion a backoff borne, arret
 * definitif si le token est refuse ou revoque, ou si la connexion est remplacee. Les trames recues
 * sont transmises a [onFrame] (interpretees par TaskRunner, #28). Ni le token ni le contenu d'une
 * trame ne vont dans [log].
 */
class AgentConnection(
    private val transport: AgentTransport,
    private val scheduler: Scheduler,
    private val backoff: ReconnectBackoff = ReconnectBackoff(),
    private val heartbeatMillis: Long = 30_000,
    private val log: (String) -> Unit = {},
) {
    @Volatile
    var state: AgentState = AgentState.Stopped
        private set

    var onState: ((AgentState) -> Unit)? = null

    var onFrame: ((String) -> Unit)? = null

    var onOpened: (() -> Unit)? = null

    private var endpoint: AgentEndpoint? = null
    private var socket: AgentSocket? = null
    private var timer: Cancellable? = null

    // Chaque tentative a son numero : les evenements d'une ancienne socket sont ignores.
    private var attempt = 0

    @Synchronized
    fun start(endpoint: AgentEndpoint) {
        drop()
        backoff.reset()
        this.endpoint = endpoint
        connect()
    }

    /** Envoie une trame sur la connexion courante ; false si aucune connexion ou trame refusee. */
    @Synchronized
    fun send(text: String): Boolean = socket?.send(text) == true

    @Synchronized
    fun stop() {
        drop()
        endpoint = null
        moveTo(AgentState.Stopped)
    }

    /** Abandonne la tentative en cours : le numero change avant close(), qui peut notifier aussitot. */
    private fun drop() {
        attempt++
        timer?.cancel()
        timer = null
        val old = socket
        socket = null
        old?.close()
    }

    private fun connect() {
        val target = endpoint ?: return
        val id = ++attempt
        moveTo(AgentState.Connecting)
        if (id != attempt) return
        val created = transport.connect(target.url, target.token, listener(id))
        if (id == attempt) socket = created else created.close()
    }

    private fun listener(id: Int) = object : AgentSocketListener {
        override fun onOpen() = ifCurrent(id) {
            moveTo(AgentState.Connected)
            scheduleHeartbeat(id)
            onOpened?.invoke()
        }

        override fun onMessage(text: String) = ifCurrent(id) { onFrame?.invoke(text) }

        override fun onClosed(code: Int) = ifCurrent(id) {
            when (code) {
                CLOSE_REPLACED -> refuse(StopReason.REPLACED)
                CLOSE_REVOKED -> refuse(StopReason.REVOKED)
                else -> retry("fermeture $code")
            }
        }

        override fun onFailure(httpStatus: Int?) = ifCurrent(id) {
            if (httpStatus == HTTP_UNAUTHORIZED) {
                refuse(StopReason.UNAUTHORIZED)
            } else {
                retry(if (httpStatus == null) "echec reseau" else "echec HTTP $httpStatus")
            }
        }
    }

    @Synchronized
    private fun ifCurrent(id: Int, action: () -> Unit) {
        if (id == attempt) action()
    }

    private fun scheduleHeartbeat(id: Int) {
        timer = scheduler.schedule(heartbeatMillis) {
            ifCurrent(id) {
                if (socket?.send(HEARTBEAT_FRAME) == true) {
                    // La connexion a tenu un intervalle complet : le delai repart du debut.
                    backoff.reset()
                    scheduleHeartbeat(id)
                } else {
                    retry("heartbeat non envoye")
                }
            }
        }
    }

    private fun retry(cause: String) {
        drop()
        val delay = backoff.nextDelayMillis()
        val id = attempt
        log("agent : $cause")
        timer = scheduler.schedule(delay) { ifCurrent(id) { connect() } }
        moveTo(AgentState.Reconnecting(delay))
    }

    private fun refuse(reason: StopReason) {
        drop()
        moveTo(AgentState.Refused(reason))
    }

    private fun moveTo(newState: AgentState) {
        if (newState == state) return
        state = newState
        log("agent : $newState")
        onState?.invoke(newState)
    }

    private companion object {
        const val HEARTBEAT_FRAME = """{"v":1,"type":"heartbeat"}"""
        const val CLOSE_REPLACED = 4001
        const val CLOSE_REVOKED = 4003
        const val HTTP_UNAUTHORIZED = 401
    }
}
