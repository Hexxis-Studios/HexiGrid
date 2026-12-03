#!/bin/sh
set -eu

destination=$1
version=45.4.1
case "${2:-amd64}" in
  amd64) arch=x64; checksum=e1d077c7a087d7e344350ea0c5cd2b7dc5af3d9bf7979474f38e0fc1a560b875 ;;
  arm64) arch=arm64; checksum=3da04c450fa682e3b80961e92a918a1c2a1a10796527a7e63dec7b8e466b6334 ;;
  *) printf '%s\n' 'HexOS Browser needs an amd64 or arm64 Linux guest.' >&2; exit 1 ;;
esac
filename=electron-v${version}-linux-${arch}.zip
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
archive=${HEXOS_ELECTRON_ARCHIVE:-"$work/$filename"}
if [ -z "${HEXOS_ELECTRON_ARCHIVE:-}" ]; then
  curl --fail --location --silent --show-error --retry 3 --output "$archive" \
    "https://github.com/electron/electron/releases/download/v${version}/${filename}"
fi
printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check --status

python3 - "$archive" "$destination" <<'PY'
from pathlib import Path
import sys
import zipfile

archive, destination = Path(sys.argv[1]), Path(sys.argv[2]).resolve()
destination.mkdir(parents=True, exist_ok=True)
with zipfile.ZipFile(archive) as source:
    for member in source.infolist():
        if not (destination / member.filename).resolve().is_relative_to(destination):
            raise SystemExit("Electron archive contains a path outside the runtime directory.")
    source.extractall(destination)
PY
chmod 0755 "$destination/electron" "$destination/chrome-sandbox"
