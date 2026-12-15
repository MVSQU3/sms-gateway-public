package com.smsgateway.storage

import com.smsgateway.domain.ResultEntry
import com.smsgateway.domain.TaskRecord
import com.smsgateway.domain.TaskStore

/** [TaskStore] sur Room : chaque écriture est une transaction terminée au retour de l'appel. */
class RoomTaskStore(database: TaskDatabase) : TaskStore {
    private val dao = database.tasks()

    override fun insertIfAbsent(record: TaskRecord): Boolean = dao.insert(record.toEntity()) != -1L

    override fun find(taskId: String): TaskRecord? = dao.find(taskId)?.toRecord()

    override fun update(record: TaskRecord) = dao.update(record.toEntity())

    override fun all(): List<TaskRecord> = dao.all().map { it.toRecord() }

    override fun delete(taskIds: List<String>) = dao.delete(taskIds)

    override fun detachAll() = dao.detachAll()
}

private fun TaskRecord.toEntity() = TaskEntity(
    taskId = taskId,
    messageId = messageId,
    maskedTo = maskedTo,
    state = state,
    reason = reason,
    receivedAt = receivedAt,
    updatedAt = updatedAt,
    sentAt = sent?.at,
    sentAcked = sent?.acked == true,
    deliveredAt = delivered?.at,
    deliveredAcked = delivered?.acked == true,
    failedAt = failed?.at,
    failedAcked = failed?.acked == true,
    unknownAt = unknown?.at,
    unknownAcked = unknown?.acked == true,
    sendingAt = sendingAt,
    segments = segments,
    detached = detached,
)

private fun TaskEntity.toRecord() = TaskRecord(
    taskId = taskId,
    messageId = messageId,
    maskedTo = maskedTo,
    state = state,
    reason = reason,
    receivedAt = receivedAt,
    updatedAt = updatedAt,
    sent = sentAt?.let { ResultEntry(it, sentAcked) },
    delivered = deliveredAt?.let { ResultEntry(it, deliveredAcked) },
    failed = failedAt?.let { ResultEntry(it, failedAcked) },
    unknown = unknownAt?.let { ResultEntry(it, unknownAcked) },
    sendingAt = sendingAt,
    segments = segments,
    detached = detached,
)
