#!/bin/zsh
set -eu

SCRIPT_DIR="${0:A:h}"
source "$SCRIPT_DIR/tunnel-credential-store.zsh"
ACCOUNT="tunnel_test_$(/usr/bin/uuidgen | tr -d '-')"
FIRST_FIXTURE="fixture-$(/usr/bin/uuidgen)"
SECOND_FIXTURE="fixture-$(/usr/bin/uuidgen)"

cleanup() {
  /usr/bin/security delete-generic-password -s "$SERVICE" -a "$ACCOUNT" >/dev/null 2>&1 || true
}
trap cleanup EXIT

save_api_key "$ACCOUNT" "$FIRST_FIXTURE"
FIRST_READ="$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT")"
[[ "$FIRST_READ" == "$FIRST_FIXTURE" ]]

save_api_key "$ACCOUNT" "$SECOND_FIXTURE"
SECOND_READ="$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT")"
[[ "$SECOND_READ" == "$SECOND_FIXTURE" ]]
# All accepted ASCII punctuation must survive the interactive parser.
PUNCTUATION="$(/usr/bin/python3 -c 'print("".join(map(chr, range(33, 127))))')"
save_api_key "$ACCOUNT" "$PUNCTUATION"
[[ "$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT")" == "$PUNCTUATION" ]]
# Escaping can double the input length; test the worst case.
BOUNDARY="$(printf '%*s' 1280 '' | tr ' ' '\"')"
save_api_key "$ACCOUNT" "$BOUNDARY"
[[ "$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT")" == "$BOUNDARY" ]]
for invalid in '' 'has space' $'has\ttab' '非ASCII' "${BOUNDARY}x"; do
  if save_api_key "$ACCOUNT" "$invalid"; then
    printf 'FAIL invalid credential accepted.\n' >&2
    exit 1
  fi
  [[ "$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT")" == "$BOUNDARY" ]]
done
printf 'PASS punctuation, 1280-character boundary and invalid input preservation.\n'


/usr/bin/security delete-generic-password -s "$SERVICE" -a "$ACCOUNT" >/dev/null
if /usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT" >/dev/null 2>&1; then
  printf 'FAIL Keychain item remained after deletion.\n' >&2
  exit 1
fi

trap - EXIT
printf 'PASS macOS Keychain save, read, update, delete, and missing-entry checks.\n'
