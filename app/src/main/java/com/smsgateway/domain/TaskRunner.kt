package com.smsgateway.domain

import com.smsgateway.sms.SmsSender

private val KNOWN_REASONS = setOf(
    "INVALID_NUMBER",
    "EMPTY_MESSAGE",
    "PERMISSION_DENIED",
    "SIM_ABSENT",
    "GENERIC_FAILURE",
    "RADIO_OFF",
    "NULL_PDU",
    "NO_SERVICE",
    "PREFIX_NOT_ALLOWED",
    "AGENT_DAILY_QUOTA",
    "AGENT_RATE_LIMIT",
)

/** Plafond côté agent (environ 10 segments), identique à MAX_MESSAGE_LENGTH du backend (`domain/phone.ts`). */
private const val MAX_BODY_LENGTH = 1600

/** Seule la liste fixée par l'ADR 0009 sort de l'appareil ; tout autre code devient UNKNOWN. */
fun reasonForBackend(code: String?): String = if (code in KNOWN_REASONS) code!! else "UNKNOWN"

/**
 * Exécute les tâches du backend (ADR 0009) : accusé de réception, contrôles avant `SmsManager`,
 * envoi, puis remontée des résultats. Une tâche (`taskId`) n'est jamais exécutée deux fois, même après
 * la mort du processus (RG-09, ADR 0012) : elle est enregistrée avant son accusé et passe à `SENDING`
 * avant l'appel à `SmsManager` ; si la base échoue à ce stade, rien ne part. Un résultat reste en
 * attente jusqu'à son `ack` et est réémis à chaque connexion. Une tâche laissée sans résultat par un
 * ancien processus passe `UNKNOWN` (ADR 0012, ADR 0014). Un envoi hors des [limits] de l'agent
 * (indicatif, quota, débit) est refusé avant `SmsManager`. Après un changement de backend, les tâches
 * [detach]ées restent connues mais leurs résultats ne partent plus. Un seul [TaskRunner] par processus, à appeler
 * depuis un seul thread, hors du thread principal. Ni le message, ni le numéro, ni un identifiant
 * complet ne vont dans [log].
 */
class TaskRunner(
    private val sender: SmsSender,
    private val permission: () -> PermissionStatus,
    private val sim: () -> SimStatus,
    private val output: (String) -> Boolean,
    private val store: TaskStore,
    private val limits: () -> SendLimits,
    private val log: (String) -> Unit = {},
    private val clock: () -> Long = System::currentTimeMillis,
) {
    /** Les tâches reçues par ce processus : leur résultat peut encore arriver. */
    private val own = mutableSetOf<String>()

    /** Tâches d'un backend précédent, gardées en mémoire pour le cas où la base devient illisible. */
    private val detached = mutableSetOf<String>()

    fun onFrame(text: String) {
        when (val frame = parseFrame(text)) {
            is IncomingFrame.Task -> run(frame.task)
            is IncomingFrame.Ack -> acknowledge(frame.taskId, frame.status)
            IncomingFrame.Ignored -> log("agent : trame ignorée")
        }
    }

    /**
     * Changement de backend (#37) : plus aucun résultat des tâches connues ne partira. false si la
     * base échoue ; rien n'est alors détaché.
     */
    fun detach(): Boolean {
        val known = stored("détachement") {
            val ids = store.all().map { it.taskId }
            store.detachAll()
            ids
        } ?: return false
        detached += known
        detached += own
        return true
    }

    /**
     * Accusé d'un segment pour un envoi que le processus ne suit plus (ADR 0014). Les segments reçus
     * auparavant sont perdus : au-delà d'un segment, seul un échec est probant.
     */
    fun onLateReport(taskId: String, segmentCount: Int, result: SegmentResult) {
        val record = stored(label(taskId)) { store.find(taskId) } ?: return
        if (record.state == TaskState.FAILED || record.state == TaskState.DELIVERED) return
        if (record.detached) detached += taskId
        val failure = result.failure
        when {
            failure != null -> emit(taskId, SendStatus.FAILED, failure.code)
            segmentCount != 1 -> Unit
            // Une livraison prouve l'envoi, et le backend n'accepte pas DELIVERED avant SENT.
            result.delivered -> {
                emit(taskId, SendStatus.SENT, null)
                emit(taskId, SendStatus.DELIVERED, null)
            }
            result.sent -> emit(taskId, SendStatus.SENT, null)
        }
    }

    /**
     * Purge les tâches anciennes, passe en `UNKNOWN` celles d'un ancien processus, puis réémet les
     * résultats restés sans `ack` (jamais un SMS).
     */
    fun onConnected() {
        stored("purge") {
            val old = purgeable(store.all(), clock())
            if (old.isNotEmpty()) store.delete(old)
        }
        recover()
        val records = stored("réémission") { store.all() } ?: return
        pendingResults(records).forEach { output(resultFrame(it.taskId, it.status, it.reason)) }
    }

    /** Les tâches d'un ancien processus restées sans résultat. Jamais celles en cours, jamais d'envoi. */
    private fun recover() {
        val records = stored("reprise") { store.all() } ?: return
        records.filter { it.taskId !in own }.forEach { record ->
            val next = record.withResult(SendStatus.UNKNOWN, null, clock()) ?: return@forEach
            stored(label(record.taskId)) {
                store.update(next)
                log("${label(record.taskId)} : ${SendStatus.UNKNOWN}")
            }
        }
    }

    private fun run(task: AgentTask) {
        val inserted = stored(label(task.taskId)) { store.insertIfAbsent(received(task)) } ?: return
        if (inserted) own += task.taskId
        output(taskAckFrame(task.taskId))
        if (!inserted) {
            log("tâche ${short(task.taskId)} déjà vue, ignorée")
            return
        }
        if (task.body.length > MAX_BODY_LENGTH) {
            log("tâche ${short(task.taskId)} rejetée : message trop long")
            emit(task.taskId, SendStatus.FAILED, "GENERIC_FAILURE")
            return
        }
        when (val check = preflight(task.to, task.body, permission(), sim())) {
            is Preflight.Rejected -> reject(task.taskId, check.reason.code)
            is Preflight.Ok -> sendWithinLimits(task.taskId, check)
        }
    }

    // Contrôle et écriture sur le même thread : deux tâches ne peuvent pas prendre la même place.
    // Historique illisible : rien ne part.
    private fun sendWithinLimits(taskId: String, check: Preflight.Ok) {
        val count = sender.segmentCount(check.text)
        val history = stored(label(taskId)) { store.all() } ?: return
        val refusal = limitRefusal(check.e164, count, history, clock(), limits())
        if (refusal != null) {
            reject(taskId, refusal)
        } else if (markSending(taskId, count)) {
            sender.send(check.e164, check.text, taskId) { segments -> onSegments(taskId, segments) }
        }
    }

    private fun reject(taskId: String, reason: String) {
        log("${label(taskId)} rejetée : $reason")
        emit(taskId, SendStatus.FAILED, reason)
    }

    // Le texte du message n'entre jamais dans la base ; un messageId hors format pourrait en contenir.
    private fun received(task: AgentTask): TaskRecord {
        val now = clock()
        return TaskRecord(
            taskId = task.taskId,
            messageId = task.messageId.takeIf(UUID_PATTERN::matches).orEmpty(),
            maskedTo = maskNumber(task.to),
            state = TaskState.RECEIVED,
            receivedAt = now,
            updatedAt = now,
        )
    }

    private fun markSending(taskId: String, segments: Int): Boolean = stored(label(taskId)) {
        val record = store.find(taskId)
        if (record != null) {
            val now = clock()
            store.update(
                record.copy(state = TaskState.SENDING, updatedAt = now, sendingAt = now, segments = segments),
            )
        }
        record != null
    } == true

    private fun acknowledge(taskId: String, status: SendStatus) {
        stored(label(taskId)) { store.find(taskId)?.let { store.update(it.acked(status)) } }
    }

    private fun onSegments(taskId: String, segments: List<SegmentResult>) {
        val aggregated = StatusAggregator.aggregate(segments)
        when (aggregated.status) {
            SendStatus.REQUESTED -> Unit
            else -> emit(taskId, aggregated.status, aggregated.failure?.code)
        }
    }

    private fun emit(taskId: String, status: SendStatus, code: String?) {
        val reason = if (status == SendStatus.FAILED) reasonForBackend(code) else null
        val isNew = stored(label(taskId)) {
            val record = store.find(taskId)
            if (record?.detached == true) detached += taskId
            val next = record?.withResult(status, reason, clock())
            if (next != null) store.update(next)
            next != null
        }
        // null : écriture impossible. Le résultat est connu, il remonte quand même.
        if (isNew == false) return
        if (taskId !in detached) output(resultFrame(taskId, status, reason))
        log("tâche ${short(taskId)} : $status")
    }

    /** null si la base échoue. Seul le type de l'erreur est journalisé : son message peut citer des données. */
    private fun <T> stored(label: String, block: () -> T): T? = try {
        block()
    } catch (e: RuntimeException) {
        log("$label : base indisponible (${e.javaClass.simpleName})")
        null
    }

    private fun label(taskId: String) = "tâche ${short(taskId)}"

    private fun short(taskId: String) = taskId.take(8)
}
