#!/bin/zsh
set -eu
SCRIPT_DIR="${0:A:h}"
TEST_DIR="$(mktemp -d)"
PROFILE="$TEST_DIR/profile.yaml"
# The test owns exactly this file and directory.
trap 'unlink "$PROFILE" 2>/dev/null || true; rmdir "$TEST_DIR"' EXIT
cp "$SCRIPT_DIR/mac-cloud-tunnel-config.example.yaml" "$PROFILE"
validate() {
  /usr/bin/ruby "$SCRIPT_DIR/read-tunnel-profile.rb" "$PROFILE" --launch
}
[[ "$(validate)" == tunnel_REPLACE_WITH_MAC_ID ]]
printf '\ncontrol_plane: {}\n' >> "$PROFILE"
if validate; then exit 1; fi
cp "$SCRIPT_DIR/mac-cloud-tunnel-config.example.yaml" "$PROFILE"
sed -i '' 's/127.0.0.1:0/0.0.0.0:8080/' "$PROFILE"
if validate; then exit 1; fi
cp "$SCRIPT_DIR/mac-cloud-tunnel-config.example.yaml" "$PROFILE"
sed -i '' 's|https://api.openai.com|https://example.invalid|' "$PROFILE"
if validate; then exit 1; fi
cp "$SCRIPT_DIR/mac-cloud-tunnel-config.example.yaml" "$PROFILE"
sed -i '' 's/env:CONTROL_PLANE_API_KEY/fixture-secret/' "$PROFILE"
if validate; then exit 1; fi
printf 'PASS profile structure, duplicate keys, public health binding, endpoint and key reference validation.\n'
