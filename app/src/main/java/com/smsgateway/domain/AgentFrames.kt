package com.smsgateway.domain

import org.json.JSONException
import org.json.JSONObject

data class AgentTask(val taskId: String, val messageId: String, val to: String, val body: String)

sealed interface IncomingFrame {
    data class Task(val task: AgentTask) : IncomingFrame

    data class Ack(val taskId: String, val status: SendStatus) : IncomingFrame

    data object Ignored : IncomingFrame
}

private const val PROTOCOL_VERSION = 1
internal val UUID_PATTERN = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")

/** Lit une trame du backend (ADR 0009). Toute trame invalide, de version ou de type inconnu donne [IncomingFrame.Ignored]. */
fun parseFrame(text: String): IncomingFrame = try {
    val json = JSONObject(text)
    if (json.opt("v") != PROTOCOL_VERSION) {
        IncomingFrame.Ignored
    } else {
        when (json.opt("type")) {
            "task" -> parseTask(json)
            "ack" -> parseAck(json)
            else -> IncomingFrame.Ignored
        }
    }
} catch (e: JSONException) {
    IncomingFrame.Ignored
}

private fun JSONObject.text(key: String): String? = opt(key) as? String

private fun parseTask(json: JSONObject): IncomingFrame {
    val taskId = json.text("taskId")
    val messageId = json.text("messageId")
    val to = json.text("to")
    val body = json.text("body")
    if (taskId == null || messageId == null || to == null || body == null) return IncomingFrame.Ignored
    if (!UUID_PATTERN.matches(taskId)) return IncomingFrame.Ignored
    // Minuscules : un même UUID en majuscules ne doit pas passer pour une autre tâche (RG-09).
    return IncomingFrame.Task(AgentTask(taskId.lowercase(), messageId, to, body))
}

private fun parseAck(json: JSONObject): IncomingFrame {
    val taskId = json.text("taskId") ?: return IncomingFrame.Ignored
    if (!UUID_PATTERN.matches(taskId)) return IncomingFrame.Ignored
    val status = when (json.text("status")) {
        "SENT" -> SendStatus.SENT
        "DELIVERED" -> SendStatus.DELIVERED
        "FAILED" -> SendStatus.FAILED
        "UNKNOWN" -> SendStatus.UNKNOWN
        else -> return IncomingFrame.Ignored
    }
    return IncomingFrame.Ack(taskId.lowercase(), status)
}

fun taskAckFrame(taskId: String): String =
    JSONObject().put("v", PROTOCOL_VERSION).put("type", "taskAck").put("taskId", taskId).toString()

/** `reason` n'est écrit que pour un FAILED : un code énuméré, jamais de texte libre (ADR 0009). */
fun resultFrame(taskId: String, status: SendStatus, reason: String?): String {
    val json = JSONObject()
        .put("v", PROTOCOL_VERSION)
        .put("type", "result")
        .put("taskId", taskId)
        .put("status", status.name)
    if (status == SendStatus.FAILED && reason != null) json.put("reason", reason)
    return json.toString()
}
