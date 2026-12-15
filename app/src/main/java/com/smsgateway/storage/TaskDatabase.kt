package com.smsgateway.storage

import android.content.Context
import androidx.room.AutoMigration
import androidx.room.ColumnInfo
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Update
import com.smsgateway.domain.TaskState

/** Une ligne par tâche (ADR 0012). Aucune colonne pour le texte du message ; numéro masqué seulement. */
@Entity(tableName = "tasks")
data class TaskEntity(
    @PrimaryKey val taskId: String,
    val messageId: String,
    val maskedTo: String,
    val state: TaskState,
    val reason: String?,
    val receivedAt: Long,
    val updatedAt: Long,
    val sentAt: Long?,
    val sentAcked: Boolean,
    val deliveredAt: Long?,
    val deliveredAcked: Boolean,
    val failedAt: Long?,
    val failedAcked: Boolean,
    val unknownAt: Long?,
    @ColumnInfo(defaultValue = "0") val unknownAcked: Boolean,
    val sendingAt: Long?,
    @ColumnInfo(defaultValue = "0") val segments: Int,
    @ColumnInfo(defaultValue = "0") val detached: Boolean,
)

@Dao
interface TaskDao {
    /** -1 si le `taskId` existe déjà. */
    @Insert(onConflict = OnConflictStrategy.IGNORE)
    fun insert(task: TaskEntity): Long

    @Query("SELECT * FROM tasks WHERE taskId = :taskId")
    fun find(taskId: String): TaskEntity?

    @Update
    fun update(task: TaskEntity)

    @Query("SELECT * FROM tasks ORDER BY receivedAt, rowid")
    fun all(): List<TaskEntity>

    @Query("DELETE FROM tasks WHERE taskId IN (:taskIds)")
    fun delete(taskIds: List<String>)

    @Query("UPDATE tasks SET detached = 1")
    fun detachAll()
}

// Aucune migration destructive : un changement de schéma exige une migration (schémas dans app/schemas).
@Database(
    entities = [TaskEntity::class],
    version = 4,
    autoMigrations = [
        AutoMigration(from = 1, to = 2),
        AutoMigration(from = 2, to = 3),
        AutoMigration(from = 3, to = 4),
    ],
)
abstract class TaskDatabase : RoomDatabase() {
    abstract fun tasks(): TaskDao

    companion object {
        /** La base ne s'ouvre qu'à la première requête, jamais sur le thread principal. */
        fun open(context: Context, name: String = "tasks.db"): TaskDatabase =
            Room.databaseBuilder(context.applicationContext, TaskDatabase::class.java, name).build()
    }
}
