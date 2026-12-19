#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $# -ne 1 || "$1" != /* || -e "$1" ]]; then
  echo 'Usage: bash get-sdk.sh /absolute/new-private-sdk-folder' >&2
  exit 2
fi
mkdir -m 0700 -- "$1"
cd "$1"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --max-time 130 https://go.dev/dl/go1.27.5.linux-amd64.tar.gz -o go.tar.gz
printf '%s  %s\n' 174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91 go.tar.gz | sha256sum --check
tar -xzf go.tar.gz
rm -- go.tar.gz
./go/bin/go version
printf 'Set GO_BIN to %s/go/bin/go for the build.\n' "$PWD"
