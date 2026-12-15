package com.smsgateway.agent

import com.smsgateway.domain.AgentSocket
import com.smsgateway.domain.AgentSocketListener
import com.smsgateway.domain.AgentTransport
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

private const val NORMAL_CLOSURE = 1000
private const val PING_SECONDS = 30L

/** WebSocket OkHttp (ADR 0009). Le token part dans `Authorization`, jamais dans l'URL ni dans un journal. */
class OkHttpAgentTransport : AgentTransport {

    // Le backend ne répond pas au heartbeat : c'est le ping sans pong qui révèle une connexion morte.
    // Aucune redirection : le token ne doit aller qu'à l'adresse saisie.
    private val client = OkHttpClient.Builder()
        .pingInterval(PING_SECONDS, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    override fun connect(url: String, token: String, listener: AgentSocketListener): AgentSocket {
        val request = try {
            Request.Builder().url(url).header("Authorization", "Bearer $token").build()
        } catch (_: IllegalArgumentException) {
            listener.onFailure(null)
            return UnusableSocket
        }
        val opened = AtomicBoolean(false)
        val webSocket = client.newWebSocket(
            request,
            object : WebSocketListener() {
                override fun onOpen(webSocket: WebSocket, response: Response) {
                    opened.set(true)
                    listener.onOpen()
                }

                override fun onMessage(webSocket: WebSocket, text: String) = listener.onMessage(text)

                // Le code est connu dès la demande de fermeture du serveur.
                override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                    webSocket.close(NORMAL_CLOSURE, null)
                    listener.onClosed(code)
                }

                override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
                    listener.onFailure(response?.code)
            },
        )
        return object : AgentSocket {
            override fun send(text: String) = webSocket.send(text)

            // Une tentative pas encore ouverte est annulée : ouverte plus tard, elle évincerait la suivante.
            override fun close() {
                if (!opened.get() || !webSocket.close(NORMAL_CLOSURE, null)) webSocket.cancel()
            }
        }
    }

    private object UnusableSocket : AgentSocket {
        override fun send(text: String) = false

        override fun close() = Unit
    }
}
