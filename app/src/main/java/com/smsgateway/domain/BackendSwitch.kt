package com.smsgateway.domain

/**
 * Connexion à une adresse saisie. Quand l'adresse change (#37), la connexion est coupée puis les
 * tâches connues sont détachées de l'ancien backend avant toute connexion au nouveau ; sans
 * détachement, pas de connexion. Un nouveau token sur la même adresse n'est pas un changement.
 * À appeler depuis le thread principal.
 */
class BackendSwitch(
    private val savedUrl: () -> String,
    private val stopConnection: () -> Unit,
    /** S'exécute sur le thread des tâches et rappelle `done` sur le thread principal. */
    private val detach: (done: (Boolean) -> Unit) -> Unit,
    /** Enregistre la configuration puis connecte. */
    connect: (AgentEndpoint) -> Unit,
    private val onFailure: () -> Unit,
) {
    private val open = connect

    // Une demande plus récente, ou une déconnexion, annule la suite de la précédente.
    private var request = 0

    fun connect(endpoint: AgentEndpoint) {
        val id = ++request
        val saved = savedUrl()
        if (saved.isEmpty() || saved == endpoint.url) {
            open(endpoint)
            return
        }
        stopConnection()
        detach { done ->
            if (id == request) {
                if (done) open(endpoint) else onFailure()
            }
        }
    }

    fun cancel() {
        request++
    }
}
