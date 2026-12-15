package com.smsgateway.domain

/** `UNKNOWN` est posé par la reprise après mort du processus (ADR 0012, ADR 0014). */
enum class TaskState { RECEIVED, SENDING, SENT, DELIVERED, FAILED, UNKNOWN }

/** Un résultat connu et l'état de son `ack`. */
data class ResultEntry(val at: Long, val acked: Boolean = false)

/**
 * Ce que l'agent garde d'une tâche (ADR 0012). Aucun champ pour le texte du message (RG-03, RG-10) et
 * seul un numéro masqué.
 */
data class TaskRecord(
    val taskId: String,
    val messageId: String,
    val maskedTo: String,
    val state: TaskState,
    val reason: String? = null,
    val receivedAt: Long,
    val updatedAt: Long,
    val sent: ResultEntry? = null,
    val delivered: ResultEntry? = null,
    val failed: ResultEntry? = null,
    val unknown: ResultEntry? = null,
    /** Instant de l'appel à `SmsManager` et nombre de segments, pour les limites de l'agent. */
    val sendingAt: Long? = null,
    val segments: Int = 0,
    /** Reçue d'un backend précédent : plus aucun de ses résultats ne part (#37). */
    val detached: Boolean = false,
)

/** Persistance des tâches. Chaque écriture est terminée au retour de l'appel. */
interface TaskStore {
    /** false si le `taskId` existe déjà ; la ligne existante n'est pas touchée. */
    fun insertIfAbsent(record: TaskRecord): Boolean

    fun find(taskId: String): TaskRecord?

    fun update(record: TaskRecord)

    /** Toutes les tâches, de la plus ancienne à la plus récente. */
    fun all(): List<TaskRecord>

    fun delete(taskIds: List<String>)

    /** Marque toutes les tâches comme détachées ; aucune n'est supprimée (déduplication, quotas). */
    fun detachAll()
}

data class PendingResult(val taskId: String, val status: SendStatus, val reason: String?)

const val RETENTION_MILLIS = 7L * 24 * 60 * 60 * 1000

private const val VISIBLE_DIGITS = 2

/** Seuls les 2 derniers chiffres restent ; une saisie hors E.164 (qui peut être du texte) est entièrement masquée. */
fun maskNumber(to: String): String =
    if (validatePhoneNumber(to) is PhoneValidation.Valid) {
        "+" + "•".repeat(to.length - 1 - VISIBLE_DIGITS) + to.takeLast(VISIBLE_DIGITS)
    } else {
        "•••"
    }

/** La tâche avec ce résultat en plus, ou null s'il n'y a rien de nouveau à enregistrer. */
fun TaskRecord.withResult(status: SendStatus, reason: String?, now: Long): TaskRecord? {
    val entry = ResultEntry(now)
    return when (status) {
        SendStatus.REQUESTED -> null
        // Seulement pour une tâche restée sans aucun résultat (ADR 0012).
        SendStatus.UNKNOWN -> if (!awaitsResult()) null else {
            copy(state = TaskState.UNKNOWN, unknown = entry, updatedAt = now)
        }
        // Un SENT tardif s'enregistre sans faire reculer un état plus avancé.
        SendStatus.SENT -> if (sent != null) null else {
            val next = if (state == TaskState.DELIVERED || state == TaskState.FAILED) state else TaskState.SENT
            copy(state = next, sent = entry, updatedAt = now)
        }
        SendStatus.DELIVERED ->
            if (delivered != null) null else copy(state = TaskState.DELIVERED, delivered = entry, updatedAt = now)
        SendStatus.FAILED ->
            if (failed != null) null else copy(state = TaskState.FAILED, reason = reason, failed = entry, updatedAt = now)
    }
}

/** La tâche avec l'`ack` de ce statut ; inchangée si ce résultat n'existe pas. */
fun TaskRecord.acked(status: SendStatus): TaskRecord = when (status) {
    SendStatus.REQUESTED -> this
    SendStatus.UNKNOWN -> copy(unknown = unknown?.copy(acked = true))
    SendStatus.SENT -> copy(sent = sent?.copy(acked = true))
    SendStatus.DELIVERED -> copy(delivered = delivered?.copy(acked = true))
    SendStatus.FAILED -> copy(failed = failed?.copy(acked = true))
}

private fun TaskRecord.awaitsResult() =
    (state == TaskState.RECEIVED || state == TaskState.SENDING) &&
        sent == null && delivered == null && failed == null

private fun TaskRecord.results() = listOf(
    // Un résultat réel remplace UNKNOWN : celui-ci n'est alors plus à remonter.
    SendStatus.UNKNOWN to unknown.takeIf { state == TaskState.UNKNOWN },
    SendStatus.SENT to sent,
    SendStatus.DELIVERED to delivered,
    SendStatus.FAILED to failed,
)

private fun TaskRecord.hasUnackedResult() =
    !detached && results().any { (_, entry) -> entry?.acked == false }

/** Résultats sans `ack` des tâches non détachées, dans l'ordre des tâches, puis `UNKNOWN`, `SENT`, `DELIVERED`, `FAILED`. */
fun pendingResults(records: List<TaskRecord>): List<PendingResult> = records.filterNot { it.detached }.flatMap { record ->
    record.results()
        .filter { (_, entry) -> entry?.acked == false }
        .map { (status, _) ->
            PendingResult(record.taskId, status, record.reason.takeIf { status == SendStatus.FAILED })
        }
}

private val TERMINAL_STATES = setOf(TaskState.DELIVERED, TaskState.FAILED, TaskState.UNKNOWN)

/** `taskId` des tâches terminées, sans résultat en attente, inchangées depuis plus de [retentionMillis]. */
fun purgeable(records: List<TaskRecord>, now: Long, retentionMillis: Long = RETENTION_MILLIS): List<String> =
    records
        .filter { it.state in TERMINAL_STATES && !it.hasUnackedResult() && now - it.updatedAt > retentionMillis }
        .map { it.taskId }
