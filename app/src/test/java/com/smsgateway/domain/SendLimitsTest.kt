package com.smsgateway.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** Plafonds d'envoi de l'agent (#36, US-24, RG-12). */
class SendLimitsTest {

    private val numero = "+33612345678"
    private val maintenant = 10 * QUOTA_WINDOW_MILLIS
    private val france = SendLimits(allowedPrefixes = listOf("+33"))

    private fun envoi(sendingAt: Long?, segments: Int = 1, state: TaskState = TaskState.SENT) = TaskRecord(
        taskId = "t",
        messageId = "m",
        maskedTo = "+•••••••••78",
        state = state,
        receivedAt = 100,
        updatedAt = 100,
        sendingAt = sendingAt,
        segments = segments,
    )

    /** [nombre] envois d'un segment, faits il y a [age] millisecondes. */
    private fun envois(nombre: Int, age: Long) = List(nombre) { envoi(maintenant - age) }

    private val recent = 1_000L
    private val ancien = 2 * RATE_WINDOW_MILLIS

    private fun refus(
        historique: List<TaskRecord> = emptyList(),
        segments: Int = 1,
        limites: SendLimits = france,
        to: String = numero,
    ) = limitRefusal(to, segments, historique, maintenant, limites)

    // parsePrefixes

    @Test
    fun un_indicatif_seul_est_accepte() {
        assertEquals(listOf("+33"), parsePrefixes("+33"))
    }

    @Test
    fun les_indicatifs_se_separent_par_des_virgules_ou_des_blancs() {
        assertEquals(
            listOf("+33", "+225", "+1", "+44", "+49"),
            parsePrefixes("  +33,+225 +1\n\t+44 , , +49, "),
        )
    }

    @Test
    fun les_doublons_sont_retires() {
        assertEquals(listOf("+33", "+225"), parsePrefixes("+33, +33 +225,+33"))
    }

    @Test
    fun un_indicatif_de_1_a_15_chiffres_est_accepte() {
        assertEquals(listOf("+1"), parsePrefixes("+1"))
        assertEquals(listOf("+123456789012345"), parsePrefixes("+123456789012345"))
    }

    @Test
    fun une_saisie_vide_ou_blanche_donne_une_liste_vide_valide() {
        listOf("", "   ", "\n\t", ",", " , ,, ").forEach { saisie ->
            assertEquals("saisie « $saisie »", emptyList<String>(), parsePrefixes(saisie))
        }
    }

    @Test
    fun une_entree_invalide_rend_la_saisie_invalide() {
        listOf(
            "33",
            "0033",
            "+",
            "+0",
            "+033",
            "+ 33",
            "++33",
            "+33a",
            "+33.",
            "+33-1",
            "+33;+225",
            "+1234567890123456",
            "+٣٣",
            "France",
        ).forEach { saisie ->
            assertNull("saisie « $saisie »", parsePrefixes(saisie))
        }
    }

    @Test
    fun une_seule_entree_invalide_parmi_des_valides_rejette_toute_la_saisie() {
        listOf("+33, 225", "+33 +0", "+33,abc,+225", "texte +33").forEach { saisie ->
            assertNull("saisie « $saisie »", parsePrefixes(saisie))
        }
    }

    // Valeurs par défaut

    @Test
    fun les_plafonds_par_defaut_sont_25_par_minute_et_200_par_jour_sans_indicatif_autorise() {
        assertEquals(SendLimits(emptyList(), 25, 200), SendLimits())
    }

    @Test
    fun les_fenetres_sont_d_une_minute_et_de_24_heures() {
        assertEquals(60_000L, RATE_WINDOW_MILLIS)
        assertEquals(86_400_000L, QUOTA_WINDOW_MILLIS)
    }

    // Indicatifs autorisés

    @Test
    fun avec_une_liste_vide_tout_numero_est_refuse() {
        listOf(numero, "+2250700000000", "+14155550100").forEach { to ->
            assertEquals(to, "PREFIX_NOT_ALLOWED", refus(limites = SendLimits(), to = to))
        }
    }

    @Test
    fun un_numero_commencant_par_un_des_indicatifs_autorises_est_permis() {
        val limites = SendLimits(allowedPrefixes = listOf("+33", "+225"))
        assertNull(refus(limites = limites, to = numero))
        assertNull(refus(limites = limites, to = "+2250700000000"))
    }

    @Test
    fun un_numero_hors_liste_est_refuse() {
        val limites = SendLimits(allowedPrefixes = listOf("+33", "+225"))
        listOf("+14155550100", "+2260700000000", "+447700900000").forEach { to ->
            assertEquals(to, "PREFIX_NOT_ALLOWED", refus(limites = limites, to = to))
        }
    }

    @Test
    fun un_indicatif_plus_precis_n_autorise_que_les_numeros_qui_le_prolongent() {
        val mobiles = SendLimits(allowedPrefixes = listOf("+336"))
        assertNull(refus(limites = mobiles, to = numero))
        assertEquals("PREFIX_NOT_ALLOWED", refus(limites = mobiles, to = "+33712345678"))
        assertNull(refus(limites = SendLimits(allowedPrefixes = listOf(numero)), to = numero))
    }

    // Quota quotidien

    @Test
    fun sous_le_quota_quotidien_l_envoi_est_permis() {
        assertNull(refus(envois(198, ancien)))
    }

    @Test
    fun le_200e_SMS_des_24_heures_est_permis() {
        assertNull(refus(envois(199, ancien)))
    }

    @Test
    fun le_201e_SMS_des_24_heures_est_refuse() {
        assertEquals("AGENT_DAILY_QUOTA", refus(envois(200, ancien)))
        assertEquals("AGENT_DAILY_QUOTA", refus(envois(250, ancien)))
    }

    @Test
    fun le_quota_quotidien_est_reglable() {
        val limites = france.copy(maxPerDay = 3)
        assertNull(refus(envois(2, ancien), limites = limites))
        assertEquals("AGENT_DAILY_QUOTA", refus(envois(3, ancien), limites = limites))
    }

    @Test
    fun un_envoi_vieux_d_exactement_24_heures_ne_compte_plus() {
        val limites = france.copy(maxPerDay = 1)
        assertNull(refus(envois(1, QUOTA_WINDOW_MILLIS), limites = limites))
        assertNull(refus(envois(1, QUOTA_WINDOW_MILLIS + 1), limites = limites))
        assertEquals("AGENT_DAILY_QUOTA", refus(envois(1, QUOTA_WINDOW_MILLIS - 1), limites = limites))
    }

    // Débit par minute

    @Test
    fun le_25e_SMS_de_la_minute_est_permis() {
        assertNull(refus(envois(24, recent)))
    }

    @Test
    fun le_26e_SMS_de_la_minute_est_refuse() {
        assertEquals("AGENT_RATE_LIMIT", refus(envois(25, recent)))
        assertEquals("AGENT_RATE_LIMIT", refus(envois(40, recent)))
    }

    @Test
    fun un_envoi_vieux_d_exactement_une_minute_ne_compte_plus_dans_le_debit() {
        val limites = france.copy(maxPerMinute = 1)
        assertNull(refus(envois(1, RATE_WINDOW_MILLIS), limites = limites))
        assertNull(refus(envois(1, RATE_WINDOW_MILLIS + 1), limites = limites))
        assertEquals("AGENT_RATE_LIMIT", refus(envois(1, RATE_WINDOW_MILLIS - 1), limites = limites))
    }

    @Test
    fun un_envoi_sorti_de_la_minute_compte_encore_dans_le_quota_quotidien() {
        val limites = france.copy(maxPerMinute = 1, maxPerDay = 2)
        assertNull(refus(envois(1, ancien), limites = limites))
        assertEquals("AGENT_DAILY_QUOTA", refus(envois(2, ancien), limites = limites))
    }

    // Messages en plusieurs segments

    @Test
    fun le_debit_compte_les_segments_et_non_les_messages() {
        val historique = listOf(envoi(maintenant - recent, 10), envoi(maintenant - recent, 10))
        assertNull(refus(historique, segments = 5))
        assertEquals("AGENT_RATE_LIMIT", refus(historique, segments = 6))
    }

    @Test
    fun le_quota_quotidien_compte_les_segments_et_non_les_messages() {
        val historique = List(2) { envoi(maintenant - ancien, 99) }
        assertNull(refus(historique, segments = 2))
        assertEquals("AGENT_DAILY_QUOTA", refus(historique, segments = 3))
    }

    @Test
    fun un_message_plus_long_que_le_debit_est_refuse_meme_sans_historique() {
        assertNull(refus(segments = 25))
        assertEquals("AGENT_RATE_LIMIT", refus(segments = 26))
    }

    // Ce qui compte

    @Test
    fun une_tache_jamais_confiee_a_SmsManager_ne_consomme_rien() {
        val limites = france.copy(maxPerMinute = 1, maxPerDay = 1)
        assertNull(refus(listOf(envoi(sendingAt = null, segments = 50)), limites = limites))
    }

    @Test
    fun l_etat_final_de_la_tache_ne_change_rien_au_comptage() {
        val limites = france.copy(maxPerMinute = 1)
        TaskState.values().forEach { etat ->
            assertEquals(
                "état $etat",
                "AGENT_RATE_LIMIT",
                refus(listOf(envoi(maintenant - recent, state = etat)), limites = limites),
            )
        }
    }

    @Test
    fun un_envoi_date_dans_le_futur_compte_quand_l_horloge_a_recule() {
        val dansUneHeure = listOf(envoi(maintenant + 3_600_000))
        val dansDeuxJours = listOf(envoi(maintenant + 2 * QUOTA_WINDOW_MILLIS))
        listOf(dansUneHeure, dansDeuxJours).forEach { historique ->
            assertEquals("AGENT_RATE_LIMIT", refus(historique, limites = france.copy(maxPerMinute = 1)))
            assertEquals("AGENT_DAILY_QUOTA", refus(historique, limites = france.copy(maxPerDay = 1)))
        }
    }

    // Ordre des motifs

    @Test
    fun le_quota_quotidien_est_signale_avant_le_debit() {
        assertEquals("AGENT_DAILY_QUOTA", refus(envois(200, recent)))
        assertEquals("AGENT_DAILY_QUOTA", refus(segments = 201))
    }

    @Test
    fun l_indicatif_interdit_est_signale_avant_les_plafonds() {
        assertEquals("PREFIX_NOT_ALLOWED", refus(envois(200, recent), to = "+14155550100"))
        assertEquals("PREFIX_NOT_ALLOWED", refus(segments = 500, limites = SendLimits()))
    }
}
