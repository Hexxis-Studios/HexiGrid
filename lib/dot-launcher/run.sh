#!/usr/bin/env bash
set -euo pipefail
umask 077
d=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
unset TS_AUTHKEY TS_AUTH_KEY TS_CLIENT_SECRET TS_ID_TOKEN TSNET_FORCE_LOGIN \
  TS_DEBUG_USE_DERP_ADDR TS_DEBUG_USE_DERP_HTTP TS_ASSUME_NETWORK_UP_FOR_TEST
export TS_DEBUG_DERP_WS_CLIENT=1 TS_NO_LOGS_NO_SUPPORT=true
if [[ "${HEXIGRID_ASSUME_NETWORK_UP:-0}" == 1 ]]; then
  export TS_ASSUME_NETWORK_UP_FOR_TEST=1
fi
exec "$d/hexigrid-dot" "$@"
