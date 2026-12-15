package com.smsgateway.domain

const val PREVIEW_MAX = 30

data class LogEntry(
    val number: String,
    val timestampMillis: Long,
    val preview: String,
    val status: SendStatus,
    val failure: FailureReason? = null,
)

// Journal en mémoire seulement (US-07) : jamais écrit sur disque ni dans logcat.
class SendLog {
    private var items: List<LogEntry> = emptyList()

    // Plus récent d'abord.
    val entries: List<LogEntry> get() = items

    fun add(
        number: String,
        message: String,
        timestampMillis: Long,
        status: SendStatus,
        failure: FailureReason? = null,
    ) {
        val preview = maskPreview(message.take(PREVIEW_MAX))
        items = listOf(LogEntry(number, timestampMillis, preview, status, failure)) + items
    }

    fun updateLast(status: SendStatus, failure: FailureReason? = null) {
        val last = items.firstOrNull() ?: return
        items = listOf(last.copy(status = status, failure = failure)) + items.drop(1)
    }
}
