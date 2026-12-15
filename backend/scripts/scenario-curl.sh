#!/usr/bin/env bash
# Scénario M1 de bout en bout en curl. Usage : API_KEY=<clé> [BASE_URL=http://127.0.0.1:3000] bash scenario-curl.sh
# Le serveur doit tourner avec un RATE_LIMIT_MAX bas (ex. 12) pour atteindre le 429.
# La clé n'est jamais affichée. Le texte du message de test est fictif.
set -u
BASE="${BASE_URL:-http://127.0.0.1:3000}"
: "${API_KEY:?API_KEY requise}"
KEY="smsgw_***"
IDEM="scenario-$(date +%s)-$RANDOM"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

# req <titre> <curl args…> : affiche statut, en-têtes utiles et corps ; clé masquée.
req() {
  local title="$1"; shift
  local code
  code=$(curl -s -o "$TMP" -D "$TMP.h" -w '%{http_code}' "$@")
  echo "### $title"
  echo "HTTP $code"
  grep -i -E '^(retry-after|www-authenticate):' "$TMP.h" | tr -d '\r'
  cat "$TMP"; echo; echo
  LAST_CODE="$code"
}
auth=(-H "Authorization: Bearer $API_KEY")
json=(-H 'Content-Type: application/json')

echo "Clé utilisée : $KEY (masquée)"; echo
req "0. GET /health (public)" "$BASE/health"
req "1. POST création (202 attendu)" -X POST "$BASE/api/v1/messages" "${auth[@]}" "${json[@]}" -H "Idempotency-Key: $IDEM" -d '{"to":"+33612345678","message":"Message de test M1"}'
ID=$(sed -n 's/.*"messageId":"\([^"]*\)".*/\1/p' "$TMP")
req "2. POST doublon, même Idempotency-Key (202, même messageId)" -X POST "$BASE/api/v1/messages" "${auth[@]}" "${json[@]}" -H "Idempotency-Key: $IDEM" -d '{"to":"+33612345678","message":"Message de test M1"}'
req "3. POST même clé, autre destinataire (409)" -X POST "$BASE/api/v1/messages" "${auth[@]}" "${json[@]}" -H "Idempotency-Key: $IDEM" -d '{"to":"+33700000000","message":"x"}'
req "4. POST numéro invalide (400)" -X POST "$BASE/api/v1/messages" "${auth[@]}" "${json[@]}" -H "Idempotency-Key: $IDEM-bad" -d '{"to":"0612345678","message":"x"}'
req "5. GET /api/v1/messages/$ID (200, sans body)" "$BASE/api/v1/messages/$ID" "${auth[@]}"
req "6. GET identifiant inconnu (404)" "$BASE/api/v1/messages/00000000-0000-4000-8000-000000000000" "${auth[@]}"
req "7. GET historique, limit=5 status=PENDING (200)" "$BASE/api/v1/messages?limit=5&status=PENDING" "${auth[@]}"
req "8. GET sans clé (401)" "$BASE/api/v1/messages"
req "9. GET clé invalide (401)" "$BASE/api/v1/messages" -H "Authorization: Bearer smsgw_invalide"
echo "### 10. Rafale jusqu'au 429"
for i in $(seq 1 100); do
  code=$(curl -s -o "$TMP" -D "$TMP.h" -w '%{http_code}' "$BASE/api/v1/messages?limit=1" "${auth[@]}")
  if [ "$code" = "429" ]; then
    echo "429 reçu à la requête n°$i"; grep -i '^retry-after:' "$TMP.h" | tr -d '\r'; cat "$TMP"; echo; exit 0
  fi
done
echo "ÉCHEC : aucun 429 après 100 requêtes (RATE_LIMIT_MAX trop haut ?)"; exit 1
