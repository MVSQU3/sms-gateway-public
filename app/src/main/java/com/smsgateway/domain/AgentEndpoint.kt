package com.smsgateway.domain

class AgentEndpoint(val url: String, val token: String) {
    /** Le token ne doit jamais apparaitre dans un journal. */
    override fun toString(): String = "AgentEndpoint(url=$url)"
}

enum class EndpointError { INVALID_URL, INVALID_TOKEN }

sealed interface EndpointResult {
    data class Ok(val endpoint: AgentEndpoint) : EndpointResult

    data class Invalid(val error: EndpointError) : EndpointResult
}

private const val AGENT_PATH = "/agent/ws"

// Ni identifiants, ni parametres, ni fragment : seuls schema, hote, port et chemin sont admis.
private val URL_PATTERN =
    Regex("""(wss?://(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+])(?::(\d{1,5}))?)(?:/|$AGENT_PATH)?""")

private val TOKEN_PATTERN = Regex("smsgw_agent_[A-Za-z0-9_-]{43}")

fun parseAgentEndpoint(url: String, token: String): EndpointResult {
    val match = URL_PATTERN.matchEntire(url.trim())
    val port = match?.groupValues?.get(2).orEmpty()
    if (match == null || (port.isNotEmpty() && port.toInt() !in 1..65535)) {
        return EndpointResult.Invalid(EndpointError.INVALID_URL)
    }
    val cleanToken = token.trim()
    if (!TOKEN_PATTERN.matches(cleanToken)) return EndpointResult.Invalid(EndpointError.INVALID_TOKEN)
    return EndpointResult.Ok(AgentEndpoint(match.groupValues[1] + AGENT_PATH, cleanToken))
}
