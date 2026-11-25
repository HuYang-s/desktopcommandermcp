#!/bin/zsh
set -eu
SCRIPT_DIR="${0:A:h}"
TEST_DIR="$(mktemp -d)"
SERVICE='com.desktopcommandermcp.tunnel'
ACCOUNT="tunnel_launch_test_$(uuidgen | tr -d '-')"
SECOND_ACCOUNT="${ACCOUNT}_second"
export FIXTURE="fixture-$(uuidgen)"
export TEST_TRACE="$TEST_DIR/trace"
export TUNNEL_CLIENT="$TEST_DIR/mock-client"
PROFILE="$TEST_DIR/profile.yaml"
SECOND_PROFILE="$TEST_DIR/second.yaml"
cleanup() {
  /usr/bin/security delete-generic-password -s "$SERVICE" -a "$ACCOUNT" >/dev/null 2>&1 || true
  /usr/bin/security delete-generic-password -s "$SERVICE" -a "$SECOND_ACCOUNT" >/dev/null 2>&1 || true
  rm -rf -- "$TEST_DIR"
}
trap cleanup EXIT
write_profile() {
  cat > "$1" <<PROFILE
config_version: 1
control_plane:
  base_url: "https://api.openai.com"
  tunnel_id: "$2"
  api_key: "env:CONTROL_PLANE_API_KEY"
health:
  listen_addr: "127.0.0.1:0"
mcp:
  commands:
    - channel: main
      command: "fixture-command"
PROFILE
}
write_profile "$PROFILE" "$ACCOUNT"
write_profile "$SECOND_PROFILE" "$SECOND_ACCOUNT"
cat > "$TUNNEL_CLIENT" <<'MOCK'
#!/bin/zsh
set -eu
[[ "$CONTROL_PLANE_API_KEY" == "$FIXTURE" ]] || exit 71
printf '%s\n' "$1" >> "$TEST_TRACE"
if [[ "$1" == doctor ]]; then exit "${DOCTOR_EXIT:-0}"; fi
if [[ "$1" == run ]]; then exit "${RUN_EXIT:-0}"; fi
exit 72
MOCK
chmod +x "$TUNNEL_CLIENT"

run_interactive() {
  export TEST_START="$SCRIPT_DIR/start-mac-cloud-tunnel.command"
  export TEST_PROFILE="$1"
  export TEST_CHOICE="$2"
  /usr/bin/expect <<'EXPECT'
set timeout 15
log_user 0
spawn $env(TEST_START) $env(TEST_PROFILE)
expect {
  -glob {*future starts?*} {send -- "$env(TEST_CHOICE)\r"}
  timeout {exit 81}
  eof {exit 82}
}
expect {
  -glob {*input hidden*} {send -- "$env(FIXTURE)\r"}
  timeout {exit 83}
  eof {exit 84}
}
expect {
  eof {}
  timeout {exit 89}
}
set result [wait]
exit [lindex $result 3]
EXPECT
}
"$SCRIPT_DIR/start-mac-cloud-tunnel.command" "$PROFILE" --validate-only </dev/null
[[ ! -e "$TEST_TRACE" ]]
if MCP_COMMAND=fixture "$SCRIPT_DIR/start-mac-cloud-tunnel.command" "$PROFILE" --validate-only </dev/null; then exit 1; fi
[[ ! -e "$TEST_TRACE" ]]
printf 'PASS validate-only and inherited configuration rejection.\n'
run_interactive "$PROFILE" y
[[ "$(cat "$TEST_TRACE")" == $'doctor\nrun' ]]
[[ "$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT")" == "$FIXTURE" ]]
printf 'PASS first launch saved fixture and invoked doctor/run.\n'
: > "$TEST_TRACE"
"$SCRIPT_DIR/start-mac-cloud-tunnel.command" "$PROFILE" </dev/null
[[ "$(cat "$TEST_TRACE")" == $'doctor\nrun' ]]
printf 'PASS second launch automatically loaded fixture.\n'
# Exercise the real management entry point with an invalid update.
export TEST_MANAGE="$SCRIPT_DIR/manage-mac-tunnel-credentials.command"
export TEST_PROFILE="$PROFILE"
/usr/bin/expect <<'EXPECT'
set timeout 15
log_user 0
spawn $env(TEST_MANAGE) update $env(TEST_PROFILE)
expect {
  -glob {*input hidden*} {send -- "invalid fixture\r"}
  timeout {exit 81}
  eof {exit 82}
}
expect {
  eof {}
  timeout {exit 83}
}
set result [wait]
if {[lindex $result 3] != 1} {exit 84}
EXPECT
[[ "$(/usr/bin/security find-generic-password -w -s "$SERVICE" -a "$ACCOUNT")" == "$FIXTURE" ]]
printf 'PASS invalid update preserved the existing Keychain entry.\n'
: > "$TEST_TRACE"
if DOCTOR_EXIT=23 "$SCRIPT_DIR/start-mac-cloud-tunnel.command" "$PROFILE" </dev/null; then exit 1; else [[ $? == 23 ]]; fi
[[ "$(cat "$TEST_TRACE")" == doctor ]]
printf 'PASS doctor failure prevented run.\n'
: > "$TEST_TRACE"
if RUN_EXIT=24 "$SCRIPT_DIR/start-mac-cloud-tunnel.command" "$PROFILE" </dev/null; then exit 1; else [[ $? == 24 ]]; fi
[[ "$(cat "$TEST_TRACE")" == $'doctor\nrun' ]]
printf 'PASS run failure propagated.\n'
: > "$TEST_TRACE"
run_interactive "$SECOND_PROFILE" n
[[ "$(cat "$TEST_TRACE")" == $'doctor\nrun' ]]
if /usr/bin/security find-generic-password -w -s "$SERVICE" -a "$SECOND_ACCOUNT" >/dev/null 2>&1; then exit 1; else [[ $? == 44 ]]; fi
printf 'PASS separate tunnel and no-save option.\n'
: > "$TEST_TRACE"
if "$SCRIPT_DIR/start-mac-cloud-tunnel.command" "$SECOND_PROFILE" </dev/null; then exit 1; fi
[[ ! -s "$TEST_TRACE" ]]
printf 'PASS interrupted input prevented client launch.\n'
/usr/bin/security add-generic-password -U -s "$SERVICE" -a "$ACCOUNT" -w 'invalid fixture' >/dev/null
if "$SCRIPT_DIR/start-mac-cloud-tunnel.command" "$PROFILE" </dev/null; then exit 1; fi
[[ ! -s "$TEST_TRACE" ]]
printf 'PASS malformed saved credential rejected.\n'
"$SCRIPT_DIR/manage-mac-tunnel-credentials.command" status "$PROFILE" | grep -q 'An API key is saved'
"$SCRIPT_DIR/manage-mac-tunnel-credentials.command" delete "$PROFILE" | grep -q 'Saved API key deleted'
"$SCRIPT_DIR/manage-mac-tunnel-credentials.command" status "$PROFILE" | grep -q 'No API key is saved'
"$SCRIPT_DIR/manage-mac-tunnel-credentials.command" delete "$PROFILE" | grep -q 'No saved API key exists'
printf 'PASS management status/delete and missing-entry branches.\n'
