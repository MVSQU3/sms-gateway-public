#!/usr/bin/env bash
# Preuve M2 de bout en bout : POST -> agent Android -> SMS réel -> DELIVERED lu par GET.
# Usage : API_KEY=<clé> TO=<numéro E.164 du second téléphone> [BASE_URL=http://127.0.0.1:3000] [TIMEOUT_S=120] bash scenario-e2e.sh
# L'agent doit être connecté (service démarré sur le S10e). La clé n'est jamais affichée.
# Le texte du message est fictif et ne contient aucun secret ni OTP.
set -u
BASE="${BASE_URL:-http://127.0.0.1:3000}"
: "${API_KEY:?API_KEY requise}"
: "${TO:?TO requis (E.164)}"
TIMEOUT_S="${TIMEOUT_S:-120}"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
auth=(-H "Authorization: Bearer $API_KEY")

echo "Clé utilisée : smsgw_*** (masquée)"; echo
echo "### 1. GET /api/v1/gateway/status (connected attendu : true)"
curl -s "${auth[@]}" "$BASE/api/v1/gateway/status"; echo; echo

echo "### 2. POST /api/v1/messages (202 attendu)"
code=$(curl -s -o "$TMP" -w '%{http_code}' -X POST "$BASE/api/v1/messages" "${auth[@]}" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: e2e-$(date +%s)-$RANDOM" \
  -d "{\"to\":\"$TO\",\"message\":\"Test passerelle M2\"}")
echo "HTTP $code"; cat "$TMP"; echo
[ "$code" = "202" ] || { echo "ÉCHEC : POST non accepté"; exit 1; }
ID=$(sed -n 's/.*"messageId":"\([^"]*\)".*/\1/p' "$TMP")

echo; echo "### 3. GET /api/v1/messages/$ID jusqu'à DELIVERED (max ${TIMEOUT_S} s)"
last=""; start=$(date +%s)
while [ $(( $(date +%s) - start )) -lt "$TIMEOUT_S" ]; do
  curl -s "${auth[@]}" "$BASE/api/v1/messages/$ID" > "$TMP"
  st=$(sed -n 's/.*"status":"\([^"]*\)".*/\1/p' "$TMP")
  if [ "$st" != "$last" ]; then echo "$(( $(date +%s) - start )) s : $st"; last="$st"; fi
  case "$st" in DELIVERED|FAILED|EXPIRED) break;; esac
  sleep 1
done
cat "$TMP"; echo
case "$last" in
  DELIVERED) echo "OK : DELIVERED"; exit 0;;
  SENT) echo "SENT sans DELIVERED dans le délai (RG-04 : le statut reste SENT)"; exit 2;;
  *) echo "ÉCHEC : statut final $last"; exit 1;;
esac
