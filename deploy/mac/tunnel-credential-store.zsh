# Shared validation and Keychain operations. Source from the launchers.
SERVICE='com.desktopcommandermcp.tunnel'

valid_api_key() {
  local -x LC_ALL=C
  (( ${#1} >= 1 && ${#1} <= 1280 )) && [[ "$1" =~ '^[!-~]+$' ]]
}

prompt_api_key() {
  printf 'Enter the OpenAI tunnel runtime API key (input hidden): ' >&2
  IFS= read -r -s API_KEY || { printf '\nInput cancelled.\n' >&2; return 1; }
  printf '\n' >&2
  if ! valid_api_key "$API_KEY"; then
    unset API_KEY
    printf 'API key must contain 1–1280 printable non-space ASCII characters.\n' >&2
    return 1
  fi
}

save_api_key() {
  local account="$1" value="$2" escaped actual
  valid_api_key "$value" || return 1
  [[ "$account" =~ '^tunnel_[A-Za-z0-9_-]{1,128}$' ]] || return 1

  # security -i accepts commands over stdin. Quoting prevents special ASCII
  # characters from changing the command; the secret stays out of OS argv.
  escaped="${value//\\/\\\\}"
  escaped="${escaped//\"/\\\"}"
  if ! printf 'add-generic-password -U -s %s -a %s -w "%s"\n' "$SERVICE" "$account" "$escaped" |
      /usr/bin/security -i >/dev/null 2>&1; then
    printf 'Keychain save failed. Check Keychain access.\n' >&2
    return 1
  fi
  # Interactive security can return zero even when a command failed.
  if ! actual="$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$account")" ||
      [[ "$actual" != "$value" ]]; then
    printf 'Keychain save could not be verified.\n' >&2
    return 1
  fi
}
