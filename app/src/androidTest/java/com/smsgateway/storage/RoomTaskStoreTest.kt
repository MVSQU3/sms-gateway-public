package com.smsgateway.storage

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.smsgateway.domain.ResultEntry
import com.smsgateway.domain.TaskRecord
import com.smsgateway.domain.TaskState
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class RoomTaskStoreTest {

    // Jamais "tasks.db" : c'est la base réelle de l'agent installé.
    private val nom = "tasks-test.db"
    private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
    private lateinit var base: TaskDatabase
    private lateinit var store: RoomTaskStore

    @Before
    fun ouvrir() {
        context.deleteDatabase(nom)
        base = TaskDatabase.open(context, nom)
        store = RoomTaskStore(base)
    }

    @After
    fun fermer() {
        base.close()
        context.deleteDatabase(nom)
    }

    private fun reouvrir() {
        base.close()
        base = TaskDatabase.open(context, nom)
        store = RoomTaskStore(base)
    }

    private fun tache(taskId: String, receivedAt: Long = 100) = TaskRecord(
        taskId = taskId,
        messageId = "223e4567-e89b-42d3-a456-426614174001",
        maskedTo = "+•••••••••78",
        state = TaskState.RECEIVED,
        receivedAt = receivedAt,
        updatedAt = receivedAt,
    )

    private val complete = tache("complete", receivedAt = 200).copy(
        state = TaskState.FAILED,
        reason = "NO_SERVICE",
        updatedAt = 900,
        sent = ResultEntry(300, acked = true),
        delivered = ResultEntry(400, acked = false),
        failed = ResultEntry(500, acked = true),
    )

    @Test
    fun les_taches_sont_relues_a_l_identique_apres_fermeture_et_reouverture() {
        val minimale = tache("minimale", receivedAt = 100)
        assertTrue(store.insertIfAbsent(minimale))
        assertTrue(store.insertIfAbsent(complete))
        reouvrir()
        assertEquals(minimale, store.find("minimale"))
        assertEquals(complete, store.find("complete"))
        assertEquals(listOf(minimale, complete), store.all())
    }

    @Test
    fun chaque_etat_est_relu_a_l_identique() {
        val lignes = TaskState.values().mapIndexed { i, etat -> tache("t$i", i.toLong()).copy(state = etat) }
        lignes.forEach { store.insertIfAbsent(it) }
        reouvrir()
        assertEquals(lignes, store.all())
    }

    @Test
    fun une_tache_inconnue_est_introuvable() {
        assertNull(store.find("absente"))
        assertTrue(store.all().isEmpty())
    }

    @Test
    fun un_taskId_deja_present_est_refuse_sans_ecraser_la_ligne_meme_apres_reouverture() {
        assertTrue(store.insertIfAbsent(complete))
        reouvrir()
        assertFalse(store.insertIfAbsent(tache("complete", receivedAt = 999)))
        assertEquals(listOf(complete), store.all())
    }

    @Test
    fun une_mise_a_jour_est_persistee() {
        store.insertIfAbsent(tache("complete", receivedAt = 200))
        store.update(complete)
        reouvrir()
        assertEquals(listOf(complete), store.all())
    }

    @Test
    fun les_taches_sont_listees_de_la_plus_ancienne_a_la_plus_recente() {
        store.insertIfAbsent(tache("c", receivedAt = 300))
        store.insertIfAbsent(tache("a", receivedAt = 100))
        store.insertIfAbsent(tache("b", receivedAt = 200))
        assertEquals(listOf("a", "b", "c"), store.all().map { it.taskId })
    }

    @Test
    fun la_suppression_ne_retire_que_les_taches_demandees() {
        listOf("a", "b", "c").forEachIndexed { i, id -> store.insertIfAbsent(tache(id, i.toLong())) }
        store.delete(emptyList())
        assertEquals(3, store.all().size)
        store.delete(listOf("a", "c", "absente"))
        reouvrir()
        assertEquals(listOf("b"), store.all().map { it.taskId })
    }

    @Test
    fun la_table_n_a_aucune_colonne_pour_le_texte_du_message() {
        store.insertIfAbsent(complete)
        base.close()
        val sqlite = SQLiteDatabase.openDatabase(
            context.getDatabasePath(nom).path,
            null,
            SQLiteDatabase.OPEN_READWRITE,
        )
        val colonnes = mutableListOf<String>()
        sqlite.rawQuery("PRAGMA table_info(tasks)", null).use { curseur ->
            val index = curseur.getColumnIndexOrThrow("name")
            while (curseur.moveToNext()) colonnes += curseur.getString(index).lowercase()
        }
        sqlite.close()
        assertTrue("table tasks absente", colonnes.isNotEmpty())
        assertEquals(emptyList<String>(), colonnes.filter { it in setOf("body", "text", "message") })
    }

    // Version 2 du schéma : résultat UNKNOWN (#35)

    @Test
    fun une_tache_UNKNOWN_est_relue_a_l_identique_avec_son_ack() {
        val attente = tache("attente", 100).copy(state = TaskState.UNKNOWN, unknown = ResultEntry(700, acked = false))
        val acquittee = tache("acquittee", 200).copy(state = TaskState.UNKNOWN, unknown = ResultEntry(800, acked = true))
        val remplacee = tache("remplacee", 300).copy(
            state = TaskState.SENT,
            sent = ResultEntry(950, acked = false),
            unknown = ResultEntry(900, acked = false),
        )
        listOf(attente, acquittee, remplacee).forEach { assertTrue(store.insertIfAbsent(it)) }
        reouvrir()
        assertEquals(listOf(attente, acquittee, remplacee), store.all())
    }

    @Test
    fun le_passage_a_UNKNOWN_d_une_tache_existante_est_persiste() {
        store.insertIfAbsent(tache("a"))
        val inconnue = tache("a").copy(state = TaskState.UNKNOWN, unknown = ResultEntry(700), updatedAt = 700)
        store.update(inconnue)
        reouvrir()
        assertEquals(inconnue, store.find("a"))
    }

    @Test
    fun une_base_neuve_est_en_version_4_avec_les_colonnes_ajoutees_depuis_la_version_1() {
        store.insertIfAbsent(tache("a"))
        base.close()
        verifieSchemaVersion4()
    }

    @Test
    fun une_base_en_version_1_est_migree_sans_perdre_ses_taches() {
        base.close()
        context.deleteDatabase(nom)
        creerBaseVersion1()
        reouvrir()

        val envoi = tache("envoi", 100).copy(state = TaskState.SENDING, updatedAt = 150)
        assertEquals(listOf(envoi, complete), store.all())

        val inconnue = envoi.copy(state = TaskState.UNKNOWN, unknown = ResultEntry(1_000), updatedAt = 1_000)
        store.update(inconnue)
        reouvrir()
        assertEquals(listOf(inconnue, complete), store.all())
        base.close()
        verifieSchemaVersion4()
    }

    // Version 3 du schéma : date d'envoi et segments pour les plafonds (#36)

    @Test
    fun la_date_d_envoi_et_les_segments_sont_relus_a_l_identique() {
        val jamaisEnvoyee = tache("jamais", 100)
        val envoyee = tache("envoyee", 200)
            .copy(state = TaskState.SENDING, sendingAt = 1_795_000_000_000, segments = 3)
        assertTrue(store.insertIfAbsent(jamaisEnvoyee))
        assertTrue(store.insertIfAbsent(envoyee))
        reouvrir()
        assertEquals(listOf(jamaisEnvoyee, envoyee), store.all())
        assertNull(store.find("jamais")!!.sendingAt)
        assertEquals(0, store.find("jamais")!!.segments)
    }

    @Test
    fun le_passage_a_SENDING_avec_sa_date_d_envoi_et_ses_segments_est_persiste() {
        store.insertIfAbsent(tache("a"))
        val enCours = tache("a").copy(state = TaskState.SENDING, updatedAt = 700, sendingAt = 700, segments = 2)
        store.update(enCours)
        reouvrir()
        assertEquals(enCours, store.find("a"))
    }

    @Test
    fun une_base_en_version_2_est_migree_sans_perdre_ses_taches() {
        base.close()
        context.deleteDatabase(nom)
        creerBaseVersion2()
        reouvrir()

        val envoi = tache("envoi", 100).copy(state = TaskState.SENDING, updatedAt = 150)
        val inconnue = tache("inconnue", 300)
            .copy(state = TaskState.UNKNOWN, updatedAt = 700, unknown = ResultEntry(700, acked = true))
        assertEquals(listOf(envoi, complete, inconnue), store.all())

        val compte = envoi.copy(sendingAt = 1_000, segments = 2, updatedAt = 1_000)
        store.update(compte)
        reouvrir()
        assertEquals(listOf(compte, complete, inconnue), store.all())
        base.close()
        verifieSchemaVersion4()
    }

    // Version 4 du schéma : tâches détachées au changement de backend (#37)

    @Test
    fun le_detachement_marque_toutes_les_taches_et_persiste_apres_reouverture() {
        val minimale = tache("minimale", 100)
        store.insertIfAbsent(minimale)
        store.insertIfAbsent(complete)
        store.detachAll()
        reouvrir()
        assertEquals(listOf(minimale.copy(detached = true), complete.copy(detached = true)), store.all())
    }

    @Test
    fun une_tache_recue_apres_le_detachement_n_est_pas_detachee() {
        store.insertIfAbsent(tache("ancienne", 100))
        store.detachAll()
        store.insertIfAbsent(tache("nouvelle", 200))
        reouvrir()
        assertEquals(listOf(true, false), store.all().map { it.detached })
    }

    @Test
    fun une_mise_a_jour_conserve_le_detachement() {
        store.insertIfAbsent(tache("a"))
        store.detachAll()
        store.update(store.find("a")!!.copy(state = TaskState.SENT, sent = ResultEntry(700), updatedAt = 700))
        reouvrir()
        assertTrue(store.find("a")!!.detached)
    }

    @Test
    fun une_base_en_version_3_est_migree_sans_perdre_ses_taches() {
        base.close()
        context.deleteDatabase(nom)
        creerBaseVersion3()
        reouvrir()

        val envoi = tache("envoi", 100)
            .copy(state = TaskState.SENDING, updatedAt = 150, sendingAt = 150, segments = 2)
        val inconnue = tache("inconnue", 300)
            .copy(state = TaskState.UNKNOWN, updatedAt = 700, unknown = ResultEntry(700, acked = true))
        assertEquals(listOf(envoi, complete, inconnue), store.all())

        store.detachAll()
        reouvrir()
        assertEquals(listOf(envoi, complete, inconnue).map { it.copy(detached = true) }, store.all())
        base.close()
        verifieSchemaVersion4()
    }

    /** SQL de app/schemas/com.smsgateway.storage.TaskDatabase/1.json : une ligne en cours d'envoi et [complete]. */
    private fun creerBaseVersion1() {
        val sqlite = context.openOrCreateDatabase(nom, Context.MODE_PRIVATE, null)
        sqlite.execSQL(
            "CREATE TABLE IF NOT EXISTS `tasks` (`taskId` TEXT NOT NULL, `messageId` TEXT NOT NULL, " +
                "`maskedTo` TEXT NOT NULL, `state` TEXT NOT NULL, `reason` TEXT, `receivedAt` INTEGER NOT NULL, " +
                "`updatedAt` INTEGER NOT NULL, `sentAt` INTEGER, `sentAcked` INTEGER NOT NULL, " +
                "`deliveredAt` INTEGER, `deliveredAcked` INTEGER NOT NULL, `failedAt` INTEGER, " +
                "`failedAcked` INTEGER NOT NULL, PRIMARY KEY(`taskId`))",
        )
        sqlite.execSQL("CREATE TABLE IF NOT EXISTS room_master_table (id INTEGER PRIMARY KEY,identity_hash TEXT)")
        sqlite.execSQL(
            "INSERT OR REPLACE INTO room_master_table (id,identity_hash) " +
                "VALUES(42, '96775d5a0b55c6b710c622f4d4a1fe95')",
        )
        val insertion = "INSERT INTO tasks (taskId, messageId, maskedTo, state, reason, receivedAt, updatedAt, " +
            "sentAt, sentAcked, deliveredAt, deliveredAcked, failedAt, failedAcked) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        val message = "223e4567-e89b-42d3-a456-426614174001"
        sqlite.execSQL(
            insertion,
            arrayOf<Any?>("envoi", message, "+•••••••••78", "SENDING", null, 100, 150, null, 0, null, 0, null, 0),
        )
        sqlite.execSQL(
            insertion,
            arrayOf<Any?>("complete", message, "+•••••••••78", "FAILED", "NO_SERVICE", 200, 900, 300, 1, 400, 0, 500, 1),
        )
        sqlite.version = 1
        sqlite.close()
    }

    /**
     * SQL de app/schemas/com.smsgateway.storage.TaskDatabase/2.json : une ligne en cours d'envoi,
     * [complete] et une ligne UNKNOWN.
     */
    private fun creerBaseVersion2() {
        val sqlite = context.openOrCreateDatabase(nom, Context.MODE_PRIVATE, null)
        sqlite.execSQL(
            "CREATE TABLE IF NOT EXISTS `tasks` (`taskId` TEXT NOT NULL, `messageId` TEXT NOT NULL, " +
                "`maskedTo` TEXT NOT NULL, `state` TEXT NOT NULL, `reason` TEXT, `receivedAt` INTEGER NOT NULL, " +
                "`updatedAt` INTEGER NOT NULL, `sentAt` INTEGER, `sentAcked` INTEGER NOT NULL, " +
                "`deliveredAt` INTEGER, `deliveredAcked` INTEGER NOT NULL, `failedAt` INTEGER, " +
                "`failedAcked` INTEGER NOT NULL, `unknownAt` INTEGER, " +
                "`unknownAcked` INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(`taskId`))",
        )
        sqlite.execSQL("CREATE TABLE IF NOT EXISTS room_master_table (id INTEGER PRIMARY KEY,identity_hash TEXT)")
        sqlite.execSQL(
            "INSERT OR REPLACE INTO room_master_table (id,identity_hash) " +
                "VALUES(42, 'bc5b3a46ef646a8b1623920c18d61842')",
        )
        val insertion = "INSERT INTO tasks (taskId, messageId, maskedTo, state, reason, receivedAt, updatedAt, " +
            "sentAt, sentAcked, deliveredAt, deliveredAcked, failedAt, failedAcked, unknownAt, unknownAcked) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        val message = "223e4567-e89b-42d3-a456-426614174001"
        val masque = "+•••••••••78"
        listOf(
            arrayOf<Any?>("envoi", message, masque, "SENDING", null, 100, 150, null, 0, null, 0, null, 0, null, 0),
            arrayOf<Any?>(
                "complete", message, masque, "FAILED", "NO_SERVICE", 200, 900, 300, 1, 400, 0, 500, 1, null, 0,
            ),
            arrayOf<Any?>("inconnue", message, masque, "UNKNOWN", null, 300, 700, null, 0, null, 0, null, 0, 700, 1),
        ).forEach { sqlite.execSQL(insertion, it) }
        sqlite.version = 2
        sqlite.close()
    }

    /**
     * SQL de app/schemas/com.smsgateway.storage.TaskDatabase/3.json : une ligne en cours d'envoi,
     * [complete] et une ligne UNKNOWN.
     */
    private fun creerBaseVersion3() {
        val sqlite = context.openOrCreateDatabase(nom, Context.MODE_PRIVATE, null)
        sqlite.execSQL(
            "CREATE TABLE IF NOT EXISTS `tasks` (`taskId` TEXT NOT NULL, `messageId` TEXT NOT NULL, " +
                "`maskedTo` TEXT NOT NULL, `state` TEXT NOT NULL, `reason` TEXT, `receivedAt` INTEGER NOT NULL, " +
                "`updatedAt` INTEGER NOT NULL, `sentAt` INTEGER, `sentAcked` INTEGER NOT NULL, " +
                "`deliveredAt` INTEGER, `deliveredAcked` INTEGER NOT NULL, `failedAt` INTEGER, " +
                "`failedAcked` INTEGER NOT NULL, `unknownAt` INTEGER, " +
                "`unknownAcked` INTEGER NOT NULL DEFAULT 0, `sendingAt` INTEGER, " +
                "`segments` INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(`taskId`))",
        )
        sqlite.execSQL("CREATE TABLE IF NOT EXISTS room_master_table (id INTEGER PRIMARY KEY,identity_hash TEXT)")
        sqlite.execSQL(
            "INSERT OR REPLACE INTO room_master_table (id,identity_hash) " +
                "VALUES(42, 'b957f005cdf831aca827f40d55dd9943')",
        )
        val insertion = "INSERT INTO tasks (taskId, messageId, maskedTo, state, reason, receivedAt, updatedAt, " +
            "sentAt, sentAcked, deliveredAt, deliveredAcked, failedAt, failedAcked, unknownAt, unknownAcked, " +
            "sendingAt, segments) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        val message = "223e4567-e89b-42d3-a456-426614174001"
        val masque = "+•••••••••78"
        listOf(
            arrayOf<Any?>(
                "envoi", message, masque, "SENDING", null, 100, 150, null, 0, null, 0, null, 0, null, 0, 150, 2,
            ),
            arrayOf<Any?>(
                "complete", message, masque, "FAILED", "NO_SERVICE", 200, 900, 300, 1, 400, 0, 500, 1, null, 0,
                null, 0,
            ),
            arrayOf<Any?>(
                "inconnue", message, masque, "UNKNOWN", null, 300, 700, null, 0, null, 0, null, 0, 700, 1, null, 0,
            ),
        ).forEach { sqlite.execSQL(insertion, it) }
        sqlite.version = 3
        sqlite.close()
    }

    private fun verifieSchemaVersion4() {
        val sqlite = SQLiteDatabase.openDatabase(
            context.getDatabasePath(nom).path,
            null,
            SQLiteDatabase.OPEN_READWRITE,
        )
        assertEquals(4, sqlite.version)
        // nom de colonne -> (NOT NULL, valeur par défaut)
        val colonnes = mutableMapOf<String, Pair<Boolean, String?>>()
        sqlite.rawQuery("PRAGMA table_info(tasks)", null).use { curseur ->
            while (curseur.moveToNext()) {
                colonnes[curseur.getString(curseur.getColumnIndexOrThrow("name"))] =
                    (curseur.getInt(curseur.getColumnIndexOrThrow("notnull")) == 1) to
                        curseur.getString(curseur.getColumnIndexOrThrow("dflt_value"))
            }
        }
        sqlite.close()
        assertEquals(false, colonnes["unknownAt"]?.first)
        assertEquals(true to "0", colonnes["unknownAcked"])
        assertEquals(false, colonnes["sendingAt"]?.first)
        assertEquals(true to "0", colonnes["segments"])
        assertEquals(true to "0", colonnes["detached"])
    }
}
