// NestJS : exemple à copier dans votre projet (NestJS n'est PAS une dépendance du SDK).
// Installez le SDK : npm install ./sms-gateway-client-0.1.0.tgz
import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SmsGatewayClient } from "sms-gateway-client";
import { SmsService } from "./sms.service";

export const SMS_GATEWAY_CLIENT = Symbol("SMS_GATEWAY_CLIENT");

@Global()
@Module({
  providers: [
    {
      provide: SMS_GATEWAY_CLIENT,
      inject: [ConfigService],
      // Un seul client pour toute l'application : la clé reste côté serveur, en variable d'environnement.
      useFactory: (config: ConfigService) =>
        new SmsGatewayClient({
          baseUrl: config.getOrThrow<string>("SMS_GATEWAY_URL"),
          apiKey: config.getOrThrow<string>("SMS_GATEWAY_API_KEY"),
          timeoutMs: 10_000,
        }),
    },
    SmsService,
  ],
  exports: [SMS_GATEWAY_CLIENT, SmsService],
})
export class SmsModule {}
