import { Body, Controller, Post } from "@nestjs/common";
import { createHash, randomInt } from "node:crypto";
import { OtpRepository } from "./otp.repository";
import { SmsService } from "./sms.service";

@Controller("otp")
export class OtpController {
  constructor(
    private readonly otps: OtpRepository,
    private readonly sms: SmsService,
  ) {}

  @Post()
  async request(@Body() body: { phone: string }) {
    const code = String(randomInt(100000, 1000000));

    // 1. L'enregistrement PERSISTANT est créé (et validé en base) AVANT l'envoi.
    //    Son identifiant, attribué par la base, fournit la clé d'idempotence.
    //    Ne générez jamais un UUID « à la volée » dans cette route : un UUID neuf à chaque requête
    //    HTTP donne une clé neuve à chaque rejeu et ne protège donc d'aucun doublon.
    const otp = await this.otps.create({ phone: body.phone, codeHash: sha256(code) });

    // 2. L'envoi utilise cette clé. Si l'issue est inconnue (réseau, délai, 5xx), l'erreur remonte et
    //    la ligne reste `pending` : `retryPendingSends()` rejouera avec la MÊME clé `otp-${otp.id}`.
    const messageId = await this.sms.send(body.phone, `Votre code est ${code} (valable 5 min)`, `otp-${otp.id}`);
    await this.otps.markAccepted(otp.id, messageId);
    return { otpId: otp.id, messageId };
  }

  /**
   * À appeler par une tâche planifiée. Le code en clair n'est pas conservé : en pratique on ne rejoue
   * qu'un envoi dont le texte peut être reconstitué (ou on invalide l'OTP et on en crée un nouveau,
   * donc une NOUVELLE ligne et une NOUVELLE clé). Un rejeu de la même ligne reprend la même clé :
   * la passerelle renvoie le même `messageId` sans second SMS (et ignore le texte du rejeu).
   */
  async retryPendingSends(textFor: (otpId: string) => string): Promise<void> {
    for (const otp of await this.otps.findPendingSend()) {
      const messageId = await this.sms.send(otp.phone, textFor(otp.id), `otp-${otp.id}`);
      await this.otps.markAccepted(otp.id, messageId);
    }
  }
}

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
