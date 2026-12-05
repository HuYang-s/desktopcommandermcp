#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
case "$(uname -m)" in
  x86_64) arch=amd64; digest=9e91a539e3ae1c436d499f216a1d7514b3c86cc7779032f41b2a05821d74b03a ;;
  aarch64|arm64) arch=arm64; digest=78a5202e0737199208a0c3e8f7c123805634546b0a587b83303b973b7f56aca6 ;;
  *) echo 'Unsupported Linux architecture.' >&2; exit 1 ;;
esac
version=v0.0.21
name="tunnel-client-$version-linux-$arch.zip"
[[ ! -e tunnel-client && ! -L tunnel-client ]] || { echo 'Tunnel client already exists; retain it or move it before reinstalling.' >&2; exit 1; }
tmp="$(mktemp -d .tunnel-stage-XXXXXXXX)"
trap 'rm -rf -- "$tmp"' EXIT
curl --fail --silent --show-error --location --max-time 180 "https://github.com/openai/tunnel-client/releases/download/$version/$name" -o "$tmp/$name"
printf '%s  %s\n' "$digest" "$tmp/$name" | sha256sum --check -
mkdir "$tmp/unpacked"
if command -v unzip >/dev/null; then
  unzip -q "$tmp/$name" -d "$tmp/unpacked"
else
  python3 - "$tmp/$name" "$tmp/unpacked" <<'PYZIP'
import pathlib, stat, sys, zipfile
root=pathlib.Path(sys.argv[2]).resolve()
with zipfile.ZipFile(sys.argv[1]) as archive:
    if archive.testzip() is not None:
        raise ValueError('Corrupt ZIP')
    for item in archive.infolist():
        if not (root/item.filename).resolve().is_relative_to(root) or stat.S_ISLNK(item.external_attr>>16):
            raise ValueError('Unsafe ZIP member')
    archive.extractall(root)
    for item in archive.infolist():
        if not item.is_dir() and item.external_attr>>16 & 0o111:
            (root/item.filename).chmod(0o755)
PYZIP
fi
[[ -f "$tmp/unpacked/tunnel-client" && ! -L "$tmp/unpacked/tunnel-client" ]]
chmod 755 "$tmp/unpacked/tunnel-client"
mv -T -- "$tmp/unpacked" tunnel-client
tunnel-client/tunnel-client --version
