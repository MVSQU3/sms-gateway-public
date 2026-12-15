// Intégration simple. Lancer contre une passerelle simulée (aucun SMS) :  npm run example:basic
// Dans votre projet : import { SmsGatewayClient } from "sms-gateway-client";
import { pathToFileURL } from "node:url";
import { SmsGatewayClient, SmsGatewayError } from "sms-gateway-client";
import { startMockGateway } from "./mock-gateway.js";

/**
 * Envoie un OTP. `otpId` est l'identifiant de la ligne OTP déjà enregistrée en base : la clé
 * d'idempotence en dérive, donc un rejeu après une erreur réseau ne crée pas de doublon.
 */
export async function sendOtp(sms: SmsGatewayClient, phone: string, code: string, otpId: string) {
  const status = await sms.getGatewayStatus();
  if (!status.connected) throw new Error("SMS indisponible : proposer un autre moyen");

  try {
    const { messageId } = await sms.sendMessage({
      to: phone,
      message: `Votre code est ${code} (valable 5 min)`,
      idempotencyKey: `otp-${otpId}`,
    });
    // À stocker avec la ligne OTP, puis à suivre sans bloquer la requête de l'utilisateur.
    return messageId;
  } catch (err) {
    if (err instanceof SmsGatewayError) {
      if (err.isDailyLimit) throw new Error("Quota du jour atteint", { cause: err });
      if (err.isOutcomeUnknown) throw new Error(`Issue inconnue : rejouer avec la même clé otp-${otpId}`, { cause: err });
    }
    throw err;
  }
}

export async function main(): Promise<void> {
  const mock = await startMockGateway({ apiKey: "smsgw_demo" });
  try {
    const sms = new SmsGatewayClient({ baseUrl: mock.url, apiKey: "smsgw_demo" });
    const messageId = await sendOtp(sms, "+22501020304", "123456", "42");
    console.log("demande enregistrée :", messageId);

    const result = await sms.waitForMessage(messageId, { intervalMs: 100, maxIntervalMs: 100, timeoutMs: 5_000 });
    console.log("statut final :", result.message.status, "| livré :", result.delivered);

    const page = await sms.listMessages({ limit: 5, status: "DELIVERED" });
    console.log("historique DELIVERED :", page.items.length);
  } finally {
    await mock.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
