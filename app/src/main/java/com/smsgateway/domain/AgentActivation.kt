package com.smsgateway.domain

/** Valeur de `Intent.ACTION_BOOT_COMPLETED`, reprise ici pour garder ce paquet sans Android. */
const val BOOT_COMPLETED_ACTION = "android.intent.action.BOOT_COMPLETED"

interface ActivationStore {
    /** Écrit quand l'utilisateur démarre l'agent, effacé quand il l'arrête. */
    var agentEnabled: Boolean

    /** Dernier démarrage impossible, à signaler à la prochaine ouverture. */
    var startFailed: Boolean
}

/** « Déconnecter » efface aussi une reprise en attente : disponible même agent à l'arrêt. */
fun canDisconnect(state: AgentState, agentEnabled: Boolean) = agentEnabled || state != AgentState.Stopped

/**
 * Démarrage de l'agent et reprise après un redémarrage du téléphone (#38, ADR 0013). La reprise n'a
 * lieu que si l'utilisateur avait activé l'agent. Un refus d'Android n'est ni contourné ni retenté
 * (RG-02) : il est consigné et mémorisé.
 */
class AgentActivation(
    private val store: ActivationStore,
    /** Démarre le service au premier plan ; false si Android le refuse. */
    private val startService: () -> Boolean,
    private val startConnection: (AgentEndpoint) -> Unit,
    private val stopConnection: () -> Unit,
    private val log: (String) -> Unit,
) {
    fun userStarted() {
        store.agentEnabled = true
    }

    fun userStopped() {
        store.agentEnabled = false
        store.startFailed = false
    }

    /**
     * Connexions demandées par l'utilisateur, changement d'adresse compris (#37). L'activation tombe
     * dès que l'ancien backend est quitté et n'est écrite qu'une fois la nouvelle configuration
     * enregistrée : un changement interrompu ou échoué ne reprend rien au démarrage.
     */
    fun userConnections(
        savedUrl: () -> String,
        detach: (done: (Boolean) -> Unit) -> Unit,
        save: (AgentEndpoint) -> Unit,
        onFailure: () -> Unit,
    ) = BackendSwitch(
        savedUrl = savedUrl,
        stopConnection = {
            userStopped()
            stopConnection()
        },
        detach = detach,
        connect = {
            save(it)
            userStarted()
            start(it)
        },
        onFailure = onFailure,
    )

    /** Le service d'abord : sans lui, aucune connexion. */
    fun start(endpoint: AgentEndpoint): Boolean {
        if (!startService()) {
            fail("Démarrage du service refusé par Android")
            return false
        }
        store.startFailed = false
        startConnection(endpoint)
        return true
    }

    /** [url] et [token] sont la configuration enregistrée. */
    fun resume(action: String?, url: String, token: String) {
        if (action != BOOT_COMPLETED_ACTION || !store.agentEnabled) return
        when (val result = parseAgentEndpoint(url, token)) {
            is EndpointResult.Invalid -> fail("Reprise impossible : configuration enregistrée invalide")
            is EndpointResult.Ok -> {
                log("Reprise de l'agent au démarrage du téléphone")
                start(result.endpoint)
            }
        }
    }

    /**
     * Refus du backend. Remplacé ou révoqué : la reprise est désarmée, sinon un téléphone remplacé
     * reprendrait la place au redémarrage. Un 401 la garde : la cause peut être corrigée côté serveur.
     */
    fun refused(reason: StopReason) {
        if (reason == StopReason.UNAUTHORIZED) return
        store.agentEnabled = false
        log("Reprise au démarrage désactivée après un refus du backend")
    }

    /** Refus signalé par le service lui-même, après sa demande de démarrage. */
    fun serviceRefused() {
        fail("Passage au premier plan refusé par Android")
        stopConnection()
    }

    private fun fail(reason: String) {
        store.startFailed = true
        log(reason)
    }
}
