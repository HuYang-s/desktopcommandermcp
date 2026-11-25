#!/bin/zsh
set -eu

SCRIPT_DIR="${0:A:h}"
PROJECT_ROOT="${SCRIPT_DIR:h:h}"
PROFILE="${1:-${TUNNEL_PROFILE:-$SCRIPT_DIR/mac-cloud-tunnel-config.yaml}}"

if [[ ! -f "$PROFILE" ]]; then
  printf 'Tunnel profile not found. Copy mac-cloud-tunnel-config.example.yaml to mac-cloud-tunnel-config.yaml and configure it first.\n' >&2
  exit 1
fi
PROFILE="${PROFILE:A}"

if [[ ! -x /usr/bin/ruby ]]; then
  printf 'System Ruby is required for macOS YAML profile validation.\n' >&2
  exit 1
fi
TUNNEL_ID="$(/usr/bin/ruby "$SCRIPT_DIR/read-tunnel-profile.rb" "$PROFILE" --launch)"

if [[ -n "${TUNNEL_CLIENT:-}" ]]; then
  CLIENT="${TUNNEL_CLIENT:A}"
elif [[ -x "$PROJECT_ROOT/../tunnel-client-v0.0.21/tunnel-client" ]]; then
  CLIENT="$PROJECT_ROOT/../tunnel-client-v0.0.21/tunnel-client"
elif [[ -x "$SCRIPT_DIR/tunnel-client" ]]; then
  CLIENT="$SCRIPT_DIR/tunnel-client"
else
  printf 'OpenAI tunnel-client was not found. Set TUNNEL_CLIENT to its executable path.\n' >&2
  exit 1
fi

if [[ ! -x "$CLIENT" ]]; then
  printf 'Tunnel client is not executable.\n' >&2
  exit 1
fi
NODE="${DC_NODE_PATH:-node}"
command -v "$NODE" >/dev/null || { printf 'Node.js is required.\n' >&2; exit 1; }
"$NODE" "$PROJECT_ROOT/deploy/tunnel-launch-preflight.mjs"
if [[ "${2:-}" == --validate-only ]]; then
  exit 0
fi

source "$SCRIPT_DIR/tunnel-credential-store.zsh"
unset CONTROL_PLANE_API_KEY API_KEY

cleanup() {
  unset CONTROL_PLANE_API_KEY API_KEY
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if API_KEY="$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$TUNNEL_ID")"; then
  printf 'Loaded the tunnel API key from macOS Keychain.\n'
else
  lookup_status=$?
  if (( lookup_status != 44 )); then
    printf 'Keychain lookup failed (exit %d). Check Keychain access and try again.\n' "$lookup_status" >&2
    exit "$lookup_status"
  fi
  if [[ ! -t 0 ]]; then
    printf 'No saved API key. Run the credential manager interactively first.\n' >&2
    exit 1
  fi
  printf 'No saved API key was found for this tunnel.\n'
  printf 'Save the new key in macOS Keychain for future starts? [Y/n] '
  read -r SAVE_CHOICE || exit 1
  prompt_api_key || exit 1
  if [[ "$SAVE_CHOICE" != [nN] && "$SAVE_CHOICE" != [nN][oO] ]]; then
    save_api_key "$TUNNEL_ID" "$API_KEY" || exit 1
    printf 'API key saved in macOS Keychain.\n'
  fi
fi

if ! valid_api_key "$API_KEY"; then
  printf 'Saved API key is invalid. Run the credential manager update command.\n' >&2
  exit 1
fi
export CONTROL_PLANE_API_KEY="$API_KEY"
unset API_KEY

"$CLIENT" doctor --profile-file "$PROFILE" --explain
printf '\nStarting private MCP tunnel. Press Ctrl-C to stop.\n'
exec "$CLIENT" run --profile-file "$PROFILE"
