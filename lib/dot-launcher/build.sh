#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $# -ne 2 || "$2" != /* ]]; then
  printf 'Usage: bash build.sh approved-host1,approved-host2 /absolute/private-output-directory\n' >&2
  exit 2
fi
src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
out=$2
if [[ -e "$out" ]]; then echo 'Use a new private output directory. Existing files were not changed.' >&2; exit 2; fi
go_bin=${GO_BIN:-$(command -v go || true)}
if [[ -z "$go_bin" || "$("$go_bin" version)" != 'go version go1.27.5 linux/amd64' ]]; then
  echo 'Select the checksum-verified Go 1.27.5 Linux amd64 SDK using GO_BIN.' >&2
  exit 2
fi
stage=$(mktemp -d "$(dirname -- "$out")/.hexigrid-build.XXXXXXXX")
trap 'find "$stage" -type d -exec chmod u+w {} +; rm -rf -- "$stage"' EXIT
export GOTOOLCHAIN=local GOSUMDB=sum.golang.org GOPATH="$stage/gopath" GOCACHE="$stage/gocache" GOPROXY=https://proxy.golang.org CGO_ENABLED=0
unset GONOSUMDB GOPRIVATE GOINSECURE
cp "$src/main.go" "$src/interfaces.go" "$stage"
cd "$stage"
"$go_bin" mod init hexigrid-dot-launcher
"$go_bin" mod edit -require=tailscale.com@v1.106.5
"$go_bin" mod download tailscale.com
"$go_bin" mod verify
cp -a "$GOPATH/pkg/mod/tailscale.com@v1.106.5" "$stage/upstream"
"$go_bin" mod edit -replace "tailscale.com=$stage/upstream"
python3 -B "$src/make_overlay.py" "$src" "$stage/upstream" "$stage/overlay" "$1"
"$go_bin" build -mod=mod -p 8 -trimpath -buildvcs=false \
  -tags=ts_omit_logtail,ts_debug_websockets -overlay="$stage/overlay.json" \
  -o "$stage/hexigrid-dot" .
"$go_bin" mod verify
"$stage/hexigrid-dot" -offline-self-check
install -d -m 0700 "$out"
install -m 0700 "$stage/hexigrid-dot" "$out/hexigrid-dot"
install -m 0700 "$src/run.sh" "$out/run.sh"
if [[ -f "$stage/upstream/LICENSE" ]]; then install -m 0600 "$stage/upstream/LICENSE" "$out/TAILSCALE-LICENSE"; fi
(cd "$out" && sha256sum hexigrid-dot run.sh > SHA256SUMS)
printf 'Build and offline self-check passed. No device registered.\n'
