# sms-gateway-client

Client Node.js / TypeScript officiel de la passerelle SMS. Il remplace les `fetch`, en-têtes, erreurs HTTP et boucles de suivi que chaque backend devait écrire lui-même. Contrat de référence : [`docs/openapi.json`](../../docs/openapi.json) ; règles métier : [`docs/integration.md`](../../docs/integration.md).

- TypeScript, typage strict, **aucune dépendance d'exécution** (le `fetch` natif de Node.js).
- Publié en ESM et CommonJS, avec les types.
- **Backend uniquement** : la clé API permet d'envoyer des SMS à vos frais. Ne l'exposez jamais à un navigateur ni à une application mobile.

## 1. Prérequis
- Node.js 18 ou plus.
- L'URL de la passerelle et une clé API (`smsgw_…`), créée sur le serveur par `node dist/cli/create-key.js <label>` (voir `docs/integration.md` §2).
- Les indicatifs de vos destinataires doivent être autorisés dans l'application Android.

## 2. Installation
Le package n'est **pas publié sur npm**. Installez-le depuis une archive générée à partir du dépôt :

```bash
cd sdk/node
npm ci
npm pack            # build automatique (prepack) ; crée sms-gateway-client-0.1.0.tgz
```

Dans votre projet :

```bash
npm install /chemin/vers/sms-gateway-client-0.1.0.tgz
```

Ou directement depuis le dossier (copie, pas de lien) : `npm install /chemin/vers/sms-gateway/sdk/node`.

## 3. Configuration

```ts
import { SmsGatewayClient } from "sms-gateway-client";

const sms = new SmsGatewayClient({
  baseUrl: process.env.SMS_GATEWAY_URL!,
  apiKey: process.env.SMS_GATEWAY_API_KEY!,
});
```

| Option | Défaut | Rôle |
|---|---|---|
| `baseUrl` | requis | URL http(s) de la passerelle, sans identifiants ni paramètres (un préfixe de chemin est conservé). |
| `apiKey` | requis | Clé API, gardée en mémoire seulement. |
| `timeoutMs` | `10000` | Délai par requête. |
| `authHeader` | `"bearer"` | `"bearer"` (`Authorization: Bearer`) ou `"x-api-key"`. |
| `fetch` | `fetch` global | Pour les tests ou un proxy. |
| `maxRetries` | `0` | Nouvelles tentatives (0 à 5) après erreur réseau, délai dépassé ou 5xx. Voir §9. |
| `retryDelayMs` | `500` | Pause avant la 1re nouvelle tentative, doublée ensuite. |

Chaque méthode accepte un `signal` (`AbortSignal`) pour annuler la requête.

## 4. Envoyer un SMS

```ts
const { messageId, status } = await sms.sendMessage({
  to: "+225XXXXXXXXXX",
  message: "Votre code de vérification est 123456",
  idempotencyKey: "otp-12345", // voir §9
});
```

`status` vaut toujours `PENDING` : la passerelle **enregistre** la demande, un téléphone Android l'envoie ensuite. S'il est hors ligne, le SMS part à sa reconnexion, jusqu'à 24 h plus tard. Il n'existe pas d'annulation.

Validation locale, identique au backend, **avant** tout appel réseau (erreur `kind: "validation"`) :
- `to` : E.164 strict, `+` puis 8 à 15 chiffres, premier chiffre non nul. Aucune normalisation : `"0612345678"` ou `"+225 01 02"` sont refusés.
- `message` : non vide (un texte d'espaces est refusé), 1600 unités UTF-16 au plus (`String.length` : un émoji en vaut 2).
- `idempotencyKey` : 1 à 255 caractères. Le SDK la limite en plus à l'ASCII imprimable sans espace en bordure, car c'est une valeur d'en-tête HTTP.

## 5. Consulter l'état d'un SMS

```ts
const message = await sms.getMessage(messageId);
// { messageId, to, status, failureReason, createdAt, updatedAt, sentAt, deliveredAt }
```

| Statut | Sens | Définitif |
|---|---|---|
| `PENDING`, `PROCESSING` | en cours | non |
| `SENT` | parti du téléphone, **réception non prouvée** (peut le rester) | non |
| `DELIVERED` | accusé de réception : la seule preuve | oui |
| `FAILED` | échec, voir `failureReason` | oui |
| `UNKNOWN` | aucun résultat, **le SMS a pu partir** ; un résultat tardif le remplace | non |

### Suivi automatique

```ts
const result = await sms.waitForMessage(messageId, {
  timeoutMs: 120_000, // défaut
  intervalMs: 2_000,  // défaut, allongé de ×1,5 jusqu'à maxIntervalMs (10 s)
});

if (result.delivered) {
  /* DELIVERED : réception confirmée */
} else if (result.message.status === "FAILED") {
  console.log(result.message.failureReason);
} else {
  // result.timedOut : SENT, UNKNOWN, PENDING… sans preuve. Ne renvoyez PAS le SMS.
}
```

`waitForMessage` ne fait que des lectures : **il n'envoie, ne renvoie et ne relance jamais un SMS**. Par défaut il s'arrête sur `DELIVERED` ou `FAILED` ; `SENT` et `UNKNOWN` ne sont jamais traités comme une preuve (`delivered` n'est vrai que pour `DELIVERED`).

**Échéance globale.** `timeoutMs` (strictement positif, défaut 120 000) borne la durée totale du suivi, requêtes HTTP comprises, en plus du `timeoutMs` du client qui borne chaque requête. À l'échéance, la requête en cours est annulée et sa réponse éventuelle ignorée ; aucune nouvelle interrogation n'est lancée à ou après l'échéance.
- Au moins une lecture a réussi : le dernier état connu est renvoyé avec `timedOut: true`.
- Aucune lecture n'a réussi : une `SmsGatewayError` `kind: "timeout"`, `code: "TIMEOUT"` est levée ; sa `cause` est la dernière erreur transitoire, s'il y en a eu.
- `signal` (`AbortSignal`) annule le suivi à tout moment, y compris pendant une requête : erreur `kind: "aborted"`.

Autres options : `intervalMs` (défaut 2 000, **minimum 100**), `backoffFactor` (défaut 1,5, minimum 1), `maxIntervalMs` (défaut 10 000, au moins `intervalMs`), `until` (ex. `["DELIVERED", "FAILED", "SENT"]` pour s'arrêter plus tôt), `onPoll`. Les erreurs transitoires (réseau, délai d'une requête, 5xx, réponse illisible, 429 avec `Retry-After` respecté) sont absorbées ; 400, 401 et 404 sont levées.

## 6. Historique

```ts
const page = await sms.listMessages({
  limit: 50,            // 1 à 100 (défaut serveur : 20)
  offset: 0,
  status: "FAILED",
  from: new Date("2026-12-01T00:00:00Z"), // inclus ; Date ou chaîne ISO 8601 (sans fuseau : UTC)
  to: "2026-12-02",                       // exclu
});
// Toute combinaison Date / chaîne est acceptée. `from` doit précéder strictement `to`, comparés comme
// des instants : sinon erreur `validation` locale, sans appel HTTP.
page.items; // du plus récent au plus ancien, sans le texte des messages
```

## 7. État de la passerelle

```ts
const status = await sms.getGatewayStatus();
// { connected, lastHeartbeat, dailySent, dailyLimit }
if (!status.connected) { /* proposer un autre moyen : le SMS partirait plus tard */ }
```

`connected: true` ne garantit pas l'envoi : une coupure peut être détectée avec retard.

## 8. Gérer les erreurs

Toutes les erreurs sont des `SmsGatewayError` :

```ts
import { SmsGatewayError } from "sms-gateway-client";

try {
  await sms.sendMessage({ to, message, idempotencyKey });
} catch (err) {
  if (!(err instanceof SmsGatewayError)) throw err;
  err.kind;              // "http" | "network" | "timeout" | "aborted" | "invalid_response" | "validation"
  err.httpStatus;        // 0 si aucune réponse HTTP
  err.code;              // "DAILY_LIMIT" (serveur) ou code client : TIMEOUT, NETWORK_ERROR, ABORTED, INVALID_RESPONSE, VALIDATION_ERROR
  err.retryAfterSeconds; // en-tête Retry-After (secondes ou date HTTP)
}
```

| HTTP | Sens | Aide |
|---|---|---|
| 400 | paramètres invalides, rien d'enregistré | `kind: "http"` ; corrigez, ne rejouez pas tel quel |
| 401 | clé absente, invalide ou révoquée | `err.isAuthError` ; ne bouclez pas |
| 404 | SMS introuvable ou d'une autre clé | `err.isNotFound` |
| 409 | clé d'idempotence prise pour un autre destinataire | `err.isIdempotencyConflict` : bogue côté appelant |
| 429 | limite de débit | `err.isRateLimited` ; attendre `retryAfterSeconds`, même clé |
| 429 `DAILY_LIMIT` | quota du jour atteint, rien créé | `err.isDailyLimit` ; `retryAfterSeconds` ≈ minuit |
| 5xx, réseau, délai, réponse illisible | issue inconnue | `err.isOutcomeUnknown` : rejouez avec **la même clé** |

Les erreurs ne contiennent jamais la clé API, le texte du SMS ni le numéro ; le message du serveur (jamais construit à partir du texte reçu) est repris, tronqué à 200 caractères. Un corps non JSON (page HTML d'un proxy…) n'est jamais recopié.

## 9. Idempotence : zéro doublon

La passerelle exige `Idempotency-Key` et ne renvoie **jamais** un SMS d'elle-même. Les règles du SDK :

1. **Une clé par intention d'envoi**, fournie par vous. Le SDK n'en génère jamais.
2. **Enregistrez la clé avant l'appel** (typiquement `otp-<id de la ligne en base>`).
3. Après une erreur réseau, un délai dépassé ou un 5xx (`err.isOutcomeUnknown`), **rejouez avec exactement la même clé** : même `messageId`, aucun second SMS.
4. Un nouvel envoi voulu (nouvel OTP) utilise une **nouvelle** clé.
5. Même clé et même destinataire mais autre texte : `202` avec l'ancien `messageId`, le nouveau texte est ignoré. Un rejeu répond toujours `PENDING` : lisez l'état réel avec `getMessage`.
6. Jamais de renvoi automatique sur `UNKNOWN`, `FAILED` ou `SENT`.

Nouvelles tentatives automatiques, **désactivées par défaut** :

```ts
const sms = new SmsGatewayClient({ baseUrl, apiKey, maxRetries: 2, retryDelayMs: 500 });
```

Avec `maxRetries`, seuls l'erreur réseau, le délai dépassé et les 5xx sont rejoués, avec la même clé, pause doublée à chaque fois (max. 5). Jamais sur 4xx (dont 429), ni sur annulation, ni selon un statut de SMS.

## 10. Exemple : envoi d'un OTP

```ts
async function requestOtp(userId: string, phone: string) {
  if (!(await sms.getGatewayStatus()).connected) throw new Error("SMS indisponible");

  const otp = await db.otp.create({ userId, code: randomInt(100000, 1000000).toString() }); // clé = otp.id, avant l'envoi
  try {
    const { messageId } = await sms.sendMessage({
      to: phone,
      message: `Votre code est ${otp.code} (valable 5 min)`,
      idempotencyKey: `otp-${otp.id}`,
    });
    await db.otp.update(otp.id, { messageId });
  } catch (err) {
    if (err instanceof SmsGatewayError && err.isOutcomeUnknown) {
      // Rejouer plus tard avec otp-${otp.id} : même clé, pas de doublon.
    }
    throw err;
  }
}
```

Un OTP peut arriver bien après son expiration : faites expirer le code côté serveur, annoncez sa durée dans le SMS, et invalidez l'ancien code à chaque nouvelle demande.

## 11. Exemples exécutables
- [`examples/basic.ts`](examples/basic.ts) : intégration simple. `npm run example:basic` l'exécute contre [`examples/mock-gateway.ts`](examples/mock-gateway.ts), une passerelle simulée en mémoire : **aucun SMS n'est envoyé**.
- [`examples/nestjs/`](examples/nestjs) : module NestJS avec le client injecté par un provider (`SMS_GATEWAY_CLIENT`), un service, un contrôleur et un dépôt abstrait : la clé d'idempotence dérive de l'identifiant d'un enregistrement persistant créé avant l'envoi. NestJS n'est pas une dépendance du SDK ; ces fichiers sont à copier dans un projet Nest et ne sont pas compilés ici.

## 12. Sécurité et production
- Clé dans un secret ou une variable d'environnement, jamais dans le dépôt, un bundle front ni les logs. Une clé par application ; révocation : `node dist/cli/revoke-key.js api <label>`.
- Le SDK ne journalise rien, ne persiste rien, ne suit pas les redirections (la clé ne part jamais vers un autre hôte) et masque la clé dans `JSON.stringify(client)`.
- Utilisez `https://`. Le SDK accepte `http://` pour le développement local seulement.
- Ne journalisez ni le texte des SMS, ni les codes OTP ; masquez les numéros.
- Limitez par utilisateur et par numéro **votre** route d'OTP, sinon un tiers peut épuiser le quota quotidien (partagé entre toutes les clés).
- Prévoyez un autre moyen quand `connected` est `false` ou que le quota est atteint.
- Les envois en rafale sont refusés par le téléphone (`AGENT_RATE_LIMIT`) : étalez-les.

## Développement
```bash
npm ci
npm test            # Vitest : fetch simulé + serveur HTTP local, sans passerelle ni base
npm run typecheck
npm run lint
npm run build       # dist/esm + dist/cjs
```

Aucun test n'envoie de SMS. `test/contract.test.ts` compare le SDK à `docs/openapi.json`.

## Licence
MIT, voir [LICENSE](LICENSE).
