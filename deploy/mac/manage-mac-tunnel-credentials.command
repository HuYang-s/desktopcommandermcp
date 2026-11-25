#!/bin/zsh
set -eu

SCRIPT_DIR="${0:A:h}"
ACTION="${1:-}"
PROFILE="${2:-${TUNNEL_PROFILE:-$SCRIPT_DIR/mac-cloud-tunnel-config.yaml}}"

if [[ ! -f "$PROFILE" ]]; then
  printf 'Tunnel profile not found. Copy mac-cloud-tunnel-config.example.yaml to mac-cloud-tunnel-config.yaml and configure it first.\n' >&2
  exit 1
fi

if [[ ! -x /usr/bin/ruby ]]; then
  printf 'System Ruby is required for macOS YAML profile validation.\n' >&2
  exit 1
fi
TUNNEL_ID="$(/usr/bin/ruby "$SCRIPT_DIR/read-tunnel-profile.rb" "$PROFILE")"

source "$SCRIPT_DIR/tunnel-credential-store.zsh"
unset API_KEY
trap 'unset API_KEY' EXIT

case "$ACTION" in
  save|update)
    prompt_api_key || exit 1
    save_api_key "$TUNNEL_ID" "$API_KEY" || exit 1
    unset API_KEY
    printf 'API key saved or updated in macOS Keychain.\n'
    ;;
  status)
    if /usr/bin/security find-generic-password -s "$SERVICE" -a "$TUNNEL_ID" >/dev/null; then
      printf 'An API key is saved in macOS Keychain for this tunnel.\n'
    else
      lookup_status=$?
      if (( lookup_status != 44 )); then
        printf 'Keychain operation failed (exit %d).\n' "$lookup_status" >&2
        exit "$lookup_status"
      fi
      printf 'No API key is saved in macOS Keychain for this tunnel.\n'
    fi
    ;;
  delete)
    if /usr/bin/security delete-generic-password -s "$SERVICE" -a "$TUNNEL_ID" >/dev/null; then
      printf 'Saved API key deleted from macOS Keychain.\n'
    else
      lookup_status=$?
      if (( lookup_status != 44 )); then
        printf 'Keychain operation failed (exit %d).\n' "$lookup_status" >&2
        exit "$lookup_status"
      fi
      printf 'No saved API key exists for this tunnel.\n'
    fi
    ;;
  *)
    printf 'Usage: %s {save|update|status|delete} [profile.yaml]\n' "$0" >&2
    exit 2
    ;;
esac
