#!/usr/bin/env bash
# Run from this Dot's persistent private source directory.
set -euo pipefail
umask 077
root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
(cd "$root" && sha256sum --check --quiet SOURCE-SHA256SUMS.txt)
if [[ ! -f "$root/connection" ]]; then
  if [[ $# != 3 || $1 != connect || ! $2 =~ ^hexigrid-dot-[a-f0-9]{12}$ || ! $3 =~ ^https://[a-z0-9.-]+[.]ts[.]net$ ]]; then
    echo 'Missing saved settings. Use the original connect command in the same directory.' >&2
    exit 2
  fi
  (set -C; printf '%s %s\n' "$2" "$3" > "$root/connection")
fi
read -r device origin < "$root/connection"
if [[ $# -gt 0 && $1 == connect && $# -gt 2 && ( $2 != "$device" || $3 != "$origin" ) ]]; then
  echo "This directory belongs to another connection." >&2
  exit 2
fi
relays=derp9f.tailscale.com,derp17d.tailscale.com
common=(-device "$device" -origin "$origin" -state "$root/state" -home "$root/home" -bundle "$root/bundle")
if [[ ${1:-} == connect ]]; then
  for dir in state home bundle; do
    if [[ ! -d "$root/$dir" ]]; then mkdir -m 700 "$root/$dir"; fi
  done
  if [[ ! -f "$root/bin/hexigrid-dot" ]]; then
    if [[ -z "${GO_BIN:-}" ]]; then
      if [[ ! -x "$root/sdk/go/bin/go" ]]; then bash "$root/get-sdk.sh" "$root/sdk"; fi
      export GO_BIN="$root/sdk/go/bin/go"
    fi
    bash "$root/build.sh" "$relays" "$root/bin"
  fi
  if [[ ! -f "$root/bundle/.hexigrid-verified-bundle.json" ]]; then
    if [[ ! -e "$root/state/tailscaled.state" || "${2:-}" == authorize ]]; then common+=(-first-login); fi
    common+=(-stage-bundle)
  fi
  set --
else
  common+=(--)
fi
(cd "$root/bin" && sha256sum --check --quiet SHA256SUMS)
exec bash "$root/bin/run.sh" "${common[@]}" "$@"
