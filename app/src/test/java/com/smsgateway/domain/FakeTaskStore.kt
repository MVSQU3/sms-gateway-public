package com.smsgateway.domain

/** Store en mémoire : il survit aux [TaskRunner] qui l'utilisent, comme une base après la mort du process. */
class FakeTaskStore : TaskStore {
    private val lignes = linkedMapOf<String, TaskRecord>()

    /** Toutes les versions écrites (insertions et mises à jour), dans l'ordre. */
    val ecritures = mutableListOf<TaskRecord>()

    // Pannes simulées : l'exception retournée est levée à la place de l'opération.
    var panneInsert: Throwable? = null
    var panneUpdate: (TaskRecord) -> Throwable? = { null }
    var panneFind: Throwable? = null
    var panneAll: Throwable? = null
    var panneDetach: Throwable? = null

    override fun insertIfAbsent(record: TaskRecord): Boolean {
        panneInsert?.let { throw it }
        if (record.taskId in lignes) return false
        lignes[record.taskId] = record
        ecritures += record
        return true
    }

    override fun find(taskId: String): TaskRecord? {
        panneFind?.let { throw it }
        return lignes[taskId]
    }

    override fun update(record: TaskRecord) {
        panneUpdate(record)?.let { throw it }
        if (record.taskId !in lignes) return
        lignes[record.taskId] = record
        ecritures += record
    }

    override fun all(): List<TaskRecord> {
        panneAll?.let { throw it }
        return lignes.values.sortedBy { it.receivedAt }
    }

    override fun delete(taskIds: List<String>) {
        taskIds.forEach { lignes.remove(it) }
    }

    override fun detachAll() {
        panneDetach?.let { throw it }
        lignes.replaceAll { _, ligne -> ligne.copy(detached = true) }
    }
}
