# Intégrer la passerelle SMS dans un backend

Pour une application serveur qui veut envoyer des SMS (OTP, alertes) par la passerelle. Contrat complet : [openapi.json](openapi.json). Installation du serveur : [deploy.md](deploy.md).

**Jamais depuis un navigateur ou une application mobile** : la clé API permet d'envoyer des SMS à vos frais.

**Méthode recommandée pour Node.js / TypeScript : le [SDK officiel](../sdk/node/README.md)** (`sms-gateway-client`, Node 18+, sans dépendance). Il gère l'authentification, la validation locale, les erreurs typées (dont `DAILY_LIMIT` et `Retry-After`), l'idempotence et le suivi (`waitForMessage`). Il n'est pas publié sur npm : installez l'archive générée par `npm pack` dans `sdk/node` (voir son README). Les sections 1 à 6 et 8 valent pour tous les langages ; le contrat REST ci-dessous (et les exemples cURL) reste la référence pour Python, PHP, Java, etc.

```ts
import { SmsGatewayClient } from "sms-gateway-client";
const sms = new SmsGatewayClient({ baseUrl: process.env.SMS_GATEWAY_URL!, apiKey: process.env.SMS_GATEWAY_API_KEY! });
const { messageId } = await sms.sendMessage({ to: "+225XXXXXXXXXX", message: "Code : 123456", idempotencyKey: "otp-42" });
const { message, delivered } = await sms.waitForMessage(messageId);
```

## 1. Ce qu'il faut savoir avant d'écrire du code
- La passerelle **enregistre** une demande (`202`) ; un téléphone Android l'envoie ensuite. `202` ne veut pas dire « SMS parti ».
- **Téléphone hors ligne** : la demande reste `PENDING` et **partira à la reconnexion, jusqu'à 24 h plus tard** (puis `FAILED` / `EXPIRED`). Il n'existe ni annulation ni durée de validité par message.
- Seul `DELIVERED` prouve la réception. `SENT` peut rester `SENT` pour toujours.
- La passerelle ne renvoie jamais un SMS d'elle-même. N'ajoutez pas de renvoi automatique de votre côté.
- Pas de webhook : le suivi se fait en interrogeant l'API.
- Un seul téléphone, une seule SIM : volume faible, usage personnel.

**OTP** : un code peut arriver bien après son expiration. Faites expirer le code côté serveur, écrivez sa durée de validité dans le SMS, et à une nouvelle demande de l'utilisateur, invalidez l'ancien code.

## 2. Obtenir une clé
Sur le serveur (terminal du conteneur dans Coolify), une clé par application cliente :

```bash
node dist/cli/create-key.js mon-application
```

La clé (`smsgw_…`) n'est affichée qu'une fois. Révocation : `node dist/cli/revoke-key.js api mon-application`.

Dans votre backend, placez-la dans un secret ou une variable d'environnement, jamais dans le dépôt ni dans les logs :

```
SMS_GATEWAY_URL=https://sms.example.com
SMS_GATEWAY_API_KEY=<votre clé>
```

Authentification : `Authorization: Bearer <clé>` (ou `X-API-Key: <clé>`).

Le téléphone n'envoie que vers les **indicatifs autorisés** dans l'application Android (liste vide : tout est refusé). Vérifiez que vos destinataires y figurent.

## 3. Envoyer

`POST /api/v1/messages`

| Élément | Règle |
|---|---|
| En-tête `Idempotency-Key` | obligatoire, 1 à 255 caractères |
| `to` | E.164 : `+`, premier chiffre non nul, 8 à 15 chiffres au total, sans espaces |
| `message` | non vide, 1600 unités UTF-16 au plus (un émoji en vaut 2) |

Réponse `202` : `{"messageId":"<uuid>","status":"PENDING"}`.

### Clé d'idempotence
C'est votre protection contre les doublons.
- Une clé par **intention d'envoi** (par exemple `otp-<identifiant de la ligne en base>`), générée et **enregistrée avant** l'appel.
- Après un délai dépassé ou une erreur réseau, rejouez avec **la même clé** : même `messageId`, aucun second SMS. Une nouvelle clé envoie un nouveau SMS.
- Même clé, autre destinataire : `409`. Même clé, même destinataire, autre texte : `202` avec l'ancien `messageId`, **le nouveau texte est ignoré**.
- Un rejeu répond toujours `status: "PENDING"` : lisez l'état réel par `GET`.

### Erreurs

| Code | Sens | Que faire |
|---|---|---|
| `400` | numéro, message ou en-tête invalide ; rien n'est enregistré | corriger, ne pas rejouer tel quel |
| `401` | clé absente, inconnue ou révoquée | vérifier la configuration ; ne pas boucler (au-delà de 60 échecs par minute, l'adresse est bloquée) |
| `409` | clé d'idempotence déjà prise pour un autre destinataire | bogue côté client |
| `429` sans `code` | trop de requêtes (60 par minute et par clé par défaut, lectures comprises) | attendre `Retry-After` secondes, même clé |
| `429` avec `code: "DAILY_LIMIT"` | quota du jour atteint (200 par défaut, toutes clés confondues) ; rien n'est créé | ne pas réessayer avant `Retry-After` (minuit) |
| `5xx`, délai dépassé | issue inconnue | rejouer avec **la même clé**, en espaçant |

Corps d'erreur : `{"error":"…"}`.

## 4. Suivre l'état

`GET /api/v1/messages/{messageId}` (seulement les demandes de votre clé, sinon `404`) :

```json
{"messageId":"…","to":"+225…","status":"SENT","failureReason":null,
 "createdAt":"…","updatedAt":"…","sentAt":"…","deliveredAt":null}
```

| Statut | Sens | Définitif |
|---|---|---|
| `PENDING` | en attente du téléphone | non |
| `PROCESSING` | transmis au téléphone, pas encore de résultat | non |
| `SENT` | parti du téléphone, réception non prouvée | non (peut devenir `DELIVERED` ou `FAILED`) |
| `DELIVERED` | accusé de réception | oui |
| `FAILED` | échec, voir `failureReason` | oui |
| `UNKNOWN` | aucun résultat après 10 min : **le SMS a pu partir** | non (un résultat tardif le remplace) |

Ne renvoyez pas automatiquement un `UNKNOWN`. Pour un message à plusieurs segments, `FAILED` n'exclut pas qu'une partie soit partie.

Interrogation conseillée : toutes les 2 à 5 s pendant une minute, puis de plus en plus rarement. S'arrêter à `DELIVERED` ou `FAILED`, et après un délai raisonnable pour les autres : `SENT` sans accusé est courant.

### Motifs d'échec

| `failureReason` | Cause |
|---|---|
| `EXPIRED` | le téléphone n'a pas pris la demande dans les 24 h |
| `PREFIX_NOT_ALLOWED` | indicatif non autorisé sur le téléphone |
| `AGENT_RATE_LIMIT` | plus de 25 segments en une minute |
| `AGENT_DAILY_QUOTA` | plus de 200 segments en 24 h |
| `PERMISSION_DENIED` | permission SMS refusée sur le téléphone |
| `SIM_ABSENT`, `RADIO_OFF`, `NO_SERVICE` | SIM, mode avion ou réseau |
| `INVALID_NUMBER`, `EMPTY_MESSAGE` | refusé par le téléphone |
| `GENERIC_FAILURE`, `NULL_PDU`, `UNKNOWN` | erreur Android ou opérateur |

**Rafales** : le téléphone ne met pas en file ce qui dépasse sa limite de débit, il le **refuse** (`AGENT_RATE_LIMIT`). Après une coupure, les demandes en attente partent d'un coup et peuvent la dépasser. Étalez vos envois.

## 5. Surveiller
- `GET /health` (sans clé) : le serveur répond ; ne teste ni la base ni le téléphone.
- `GET /api/v1/gateway/status` : `{"connected":true,"lastHeartbeat":"…","dailySent":3,"dailyLimit":200}`.

`connected: false` : n'envoyez pas d'OTP, proposez un autre moyen à l'utilisateur (la demande partirait plus tard). `connected: true` ne garantit rien : une coupure peut être détectée avec retard.

Historique : `GET /api/v1/messages?limit=20&offset=0&status=FAILED&from=2026-12-01&to=2026-12-02`. Le texte des messages n'est jamais renvoyé.

## 6. Essayer à la main
Cette commande **envoie un vrai SMS**.

```bash
curl -sS -X POST "$SMS_GATEWAY_URL/api/v1/messages" \
  -H "Authorization: Bearer $SMS_GATEWAY_API_KEY" \
  -H "Idempotency-Key: essai-001" \
  -H "Content-Type: application/json" \
  -d '{"to":"+225XXXXXXXXXX","message":"Essai passerelle"}'
```

## 7. Client TypeScript minimal sans le SDK (Node 18 ou plus)

Préférez le [SDK](../sdk/node/README.md). Cet exemple montre le strict nécessaire si vous ne pouvez pas l'installer.

```ts
const BASE = process.env.SMS_GATEWAY_URL!;
const API_KEY = process.env.SMS_GATEWAY_API_KEY!;

export type Status = "PENDING" | "PROCESSING" | "SENT" | "DELIVERED" | "FAILED" | "UNKNOWN";

export class SmsError extends Error {
  constructor(
    readonly httpStatus: number,
    message: string,
    readonly code?: string,
    readonly retryAfterS?: number,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${API_KEY}`, ...(init.headers as Record<string, string>) },
    signal: AbortSignal.timeout(10_000),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const retryAfter = res.headers.get("retry-after");
    throw new SmsError(res.status, body.error ?? res.statusText, body.code, retryAfter ? Number(retryAfter) : undefined);
  }
  return body as T;
}

/** idempotencyKey : enregistrée par l'appelant AVANT l'appel, réutilisée à chaque nouvel essai. */
export async function sendSms(to: string, message: string, idempotencyKey: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await call<{ messageId: string }>("/api/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": idempotencyKey },
        body: JSON.stringify({ to, message }),
      });
      return r.messageId;
    } catch (err) {
      // Rejouable : réseau, délai dépassé, 5xx. Même clé, donc pas de doublon.
      const retryable = !(err instanceof SmsError) || err.httpStatus >= 500;
      if (!retryable || attempt >= 3) throw err;
      await new Promise((r) => setTimeout(r, attempt * 1000));
    }
  }
}

export const getSms = (messageId: string) =>
  call<{ status: Status; failureReason: string | null }>(`/api/v1/messages/${messageId}`);

export const gatewayStatus = () =>
  call<{ connected: boolean; lastHeartbeat: string | null; dailySent: number; dailyLimit: number }>(
    "/api/v1/gateway/status",
  );
```

Utilisation :

```ts
if (!(await gatewayStatus()).connected) throw new Error("SMS indisponible");
const messageId = await sendSms("+225XXXXXXXXXX", "Votre code : 123456 (5 min)", `otp-${otpId}`);
// Enregistrer messageId, puis suivre avec getSms(messageId).
```

Ne journalisez ni le texte du message, ni le code, ni la clé API ; masquez les numéros.

## 8. Avant la mise en production
- [ ] Clé propre à l'application, dans un secret.
- [ ] `Idempotency-Key` enregistrée en base avant l'appel.
- [ ] Aucun renvoi automatique sur `UNKNOWN` ou `FAILED`.
- [ ] Limite par utilisateur et par numéro sur **votre** route d'OTP (sinon un tiers peut épuiser le quota).
- [ ] Autre moyen prévu quand `connected` est `false` ou que le quota est atteint.
- [ ] Expiration des OTP côté serveur.
- [ ] Indicatifs des destinataires autorisés sur le téléphone.
