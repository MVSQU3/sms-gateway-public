import { Inject, Injectable, Logger, ServiceUnavailableException, HttpException } from "@nestjs/common";
import { SmsGatewayClient, SmsGatewayError } from "sms-gateway-client";
import { SMS_GATEWAY_CLIENT } from "./sms.module";

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);

  constructor(@Inject(SMS_GATEWAY_CLIENT) private readonly sms: SmsGatewayClient) {}

  /**
   * `idempotencyKey` : générée et enregistrée par l'appelant AVANT cet appel (ex. `otp-${otp.id}`).
   * Ne journalisez ni le numéro complet, ni le texte, ni la clé API.
   */
  async send(to: string, message: string, idempotencyKey: string): Promise<string> {
    try {
      const { messageId } = await this.sms.sendMessage({ to, message, idempotencyKey });
      return messageId;
    } catch (err) {
      if (err instanceof SmsGatewayError) {
        this.logger.warn(`SMS refusé : kind=${err.kind} http=${err.httpStatus} code=${err.code ?? "-"}`);
        if (err.isDailyLimit || err.isRateLimited) {
          throw new HttpException("SMS temporairement indisponible", 429);
        }
        if (err.isOutcomeUnknown) throw new ServiceUnavailableException("Issue de l'envoi inconnue");
      }
      throw err;
    }
  }

  status(messageId: string) {
    return this.sms.getMessage(messageId);
  }
}
