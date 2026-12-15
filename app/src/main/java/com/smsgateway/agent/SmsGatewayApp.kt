package com.smsgateway.agent

import android.app.Application

class SmsGatewayApp : Application() {
    val agent: AgentController by lazy { AgentController(this) }
}
