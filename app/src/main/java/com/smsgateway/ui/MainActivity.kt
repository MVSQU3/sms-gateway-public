package com.smsgateway.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import com.smsgateway.R
import com.smsgateway.agent.AgentController
import com.smsgateway.agent.SmsGatewayApp
import com.smsgateway.databinding.ActivityMainBinding
import com.smsgateway.device.BatteryExemption
import com.smsgateway.device.DeviceStateReader
import com.smsgateway.domain.AgentState
import com.smsgateway.domain.canDisconnect
import com.smsgateway.domain.EndpointError
import com.smsgateway.domain.PermissionStatus
import com.smsgateway.domain.SendLimits
import com.smsgateway.domain.SendStatus
import com.smsgateway.domain.SimStatus
import com.smsgateway.sms.AndroidSmsSender
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MainActivity : AppCompatActivity() {

    private lateinit var binding: ActivityMainBinding
    private lateinit var reader: DeviceStateReader
    private lateinit var battery: BatteryExemption
    private val agent: AgentController get() = (application as SmsGatewayApp).agent

    // La connexion démarre sans attendre la réponse : un refus ne masque que la notification.
    private val notificationLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { agent.refreshNotice() }

    private val sendViewModel: SendViewModel by lazy {
        ViewModelProvider(
            this,
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    val deviceReader = DeviceStateReader(applicationContext)
                    return SendViewModel(
                        AndroidSmsSender(applicationContext),
                        { deviceReader.permission() },
                        { deviceReader.sim() },
                    ) as T
                }
            },
        )[SendViewModel::class.java]
    }

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            binding.requestResult.setText(
                when {
                    granted -> R.string.result_granted
                    shouldShowRequestPermissionRationale(Manifest.permission.SEND_SMS) -> R.string.result_denied_dialog
                    else -> R.string.result_denied_blocked
                },
            )
            render()
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        reader = DeviceStateReader(this)
        binding.requestPermission.setOnClickListener {
            permissionLauncher.launch(Manifest.permission.SEND_SMS)
        }
        binding.sendButton.setOnClickListener {
            sendViewModel.submit(binding.numberInput.text.toString(), binding.messageInput.text.toString())
        }
        sendViewModel.onState = { renderSend(it) }
        renderSend(sendViewModel.state)
        setUpAgent()
        setUpBattery()
    }

    // Le contexte de l'activité : les écrans de réglages s'ouvrent dans sa tâche.
    private fun setUpBattery() {
        battery = BatteryExemption(this)
        binding.batteryRequest.setOnClickListener { showBatteryFailure(battery.request()) }
        binding.batterySettings.setOnClickListener { showBatteryFailure(battery.openSettings()) }
    }

    private fun showBatteryFailure(opened: Boolean) {
        if (!opened) binding.batteryStatus.setText(R.string.battery_unavailable)
    }

    private fun renderBattery() {
        val granted = battery.granted
        binding.batteryStatus.setText(if (granted) R.string.battery_exempt else R.string.battery_optimized)
        binding.batteryRequest.isEnabled = !granted
    }

    private fun setUpAgent() {
        if (binding.agentUrl.text.isEmpty()) binding.agentUrl.setText(agent.savedUrl)
        binding.agentConnect.setOnClickListener { connectAgent() }
        binding.agentDisconnect.setOnClickListener {
            agent.disconnect()
            renderAgent(agent.state) // déjà à l'arrêt, aucun changement d'état ne le ferait
        }
        agent.onState = { renderAgent(it) }
        agent.onSwitchFailed = { binding.agentStatus.setText(R.string.agent_switch_failed) }
        renderAgent(agent.state)
        setUpPrefixes()
    }

    private fun setUpPrefixes() {
        val limits = SendLimits()
        binding.agentLimits.text = getString(R.string.agent_limits, limits.maxPerMinute, limits.maxPerDay)
        binding.allowedPrefixes.setText(agent.allowedPrefixes.joinToString(", "))
        binding.savePrefixes.setOnClickListener {
            if (agent.saveAllowedPrefixes(binding.allowedPrefixes.text.toString())) {
                binding.allowedPrefixes.setText(agent.allowedPrefixes.joinToString(", "))
                renderPrefixes()
            } else {
                binding.prefixesStatus.setText(R.string.agent_prefixes_invalid)
            }
        }
        renderPrefixes()
    }

    private fun renderPrefixes() {
        val prefixes = agent.allowedPrefixes
        binding.prefixesStatus.text = if (prefixes.isEmpty()) {
            getString(R.string.agent_prefixes_empty)
        } else {
            getString(R.string.agent_prefixes_active, prefixes.joinToString(", "))
        }
    }

    private fun connectAgent() {
        val error = agent.connect(binding.agentUrl.text.toString(), binding.agentToken.text.toString())
        if (error != null) {
            binding.agentStatus.setText(
                when (error) {
                    EndpointError.INVALID_URL -> R.string.agent_invalid_url
                    EndpointError.INVALID_TOKEN -> R.string.agent_invalid_token
                },
            )
            return
        }
        binding.agentToken.text.clear()
        renderAgent(agent.state)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    private fun renderAgent(state: AgentState) {
        binding.agentStatus.text = getString(R.string.agent_status, agent.describe(state))
        binding.agentDisconnect.isEnabled = canDisconnect(state, agent.agentEnabled)
        binding.agentStartFailure.visibility = if (agent.startFailed) View.VISIBLE else View.GONE
        binding.agentToken.setHint(
            if (agent.hasToken) R.string.agent_hint_token_saved else R.string.agent_hint_token,
        )
    }

    override fun onDestroy() {
        sendViewModel.onState = null
        agent.onState = null
        agent.onSwitchFailed = null
        super.onDestroy()
    }

    private fun renderLog() {
        val entries = sendViewModel.log
        binding.logView.text = if (entries.isEmpty()) {
            getString(R.string.log_empty)
        } else {
            val format = SimpleDateFormat("dd/MM HH:mm:ss", Locale.getDefault())
            entries.joinToString("\n") { e ->
                val result = if (e.failure != null) "${e.status} (${failureLabel(e.failure.code)})" else e.status.name
                getString(R.string.log_line, format.format(Date(e.timestampMillis)), e.number, e.preview, result)
            }
        }
    }

    private fun renderSend(state: SendUiState) {
        renderLog()
        binding.sendButton.isEnabled = !state.inProgress
        binding.sendStatus.text = when (state.status) {
            null -> getString(R.string.status_idle)
            SendStatus.REQUESTED -> getString(R.string.status_requested)
            SendStatus.SENT -> getString(R.string.status_sent)
            SendStatus.DELIVERED -> getString(R.string.status_delivered)
            SendStatus.FAILED -> getString(R.string.status_failed, failureLabel(state.failure?.code))
            SendStatus.UNKNOWN -> getString(R.string.status_unknown)
        }
    }

    private fun failureLabel(code: String?): String = when (code) {
        "INVALID_NUMBER" -> getString(R.string.reason_invalid_number)
        "EMPTY_MESSAGE" -> getString(R.string.reason_empty_message)
        "PERMISSION_DENIED" -> getString(R.string.reason_permission_denied)
        "SIM_ABSENT" -> getString(R.string.reason_sim_absent)
        "RADIO_OFF" -> getString(R.string.reason_radio_off)
        "NO_SERVICE" -> getString(R.string.reason_no_service)
        "MULTIPART_UNSUPPORTED" -> getString(R.string.reason_multipart)
        else -> code ?: "?"
    }

    override fun onResume() {
        super.onResume()
        render()
        renderBattery()
        renderAgent(agent.state) // un échec de démarrage a pu survenir en arrière-plan
    }

    private fun render() {
        val permission = reader.permission()
        val sim = reader.sim()
        binding.permissionStatus.text = getString(
            R.string.permission_label,
            getString(
                when (permission) {
                    PermissionStatus.GRANTED -> R.string.permission_granted
                    PermissionStatus.DENIED -> R.string.permission_denied
                    PermissionStatus.UNAVAILABLE -> R.string.permission_unavailable
                },
            ),
        )
        binding.simStatus.text = getString(
            R.string.sim_label,
            getString(
                when (sim) {
                    SimStatus.READY -> R.string.sim_ready
                    SimStatus.ABSENT -> R.string.sim_absent
                    SimStatus.OTHER -> R.string.sim_other
                },
            ),
        )
        binding.requestPermission.isEnabled = permission == PermissionStatus.DENIED
        binding.instructions.visibility = if (permission == PermissionStatus.GRANTED) View.GONE else View.VISIBLE
        binding.instructions.setText(
            if (permission == PermissionStatus.UNAVAILABLE) R.string.instructions_unavailable else R.string.instructions_denied,
        )
    }
}
