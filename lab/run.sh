#!/bin/sh
# Latency lab: the real server code against the stand-in infinitary-axi, in a
# phone-sized headless Chromium. With AXI_MODE=door (the default) every call
# first pays the launcher's shell, curl TLS and the door's lsof/ps, as the
# installed app does. Never touches the installed app or real cards.
# Fails unless the next card is painted within 200 ms of the tap (median).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
LAB_DIR=$(mktemp -d "${TMPDIR:-/tmp}/remote-lab-XXXXXX")
export LAB_DIR
export STANDIN_STATE="$LAB_DIR/state.json"
export LAB_PORT=${LAB_PORT:-18790}
export AXI_MODE=${AXI_MODE:-door}
cd "$root"
pids=""
cleanup() { for p in $pids; do kill "$p" 2>/dev/null || true; done; rm -rf "$LAB_DIR"; }
trap cleanup EXIT INT TERM
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=127.0.0.1 \
  -addext subjectAltName=IP:127.0.0.1 -keyout "$LAB_DIR/door.key" -out "$LAB_DIR/door.crt" 2>/dev/null
openssl x509 -in "$LAB_DIR/door.crt" -pubkey -noout | openssl pkey -pubin -outform der \
  | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=' >"$LAB_DIR/door.pin"
echo '{"cards":[],"board":{"projects":[],"tasks":[]}}' >"$STANDIN_STATE"
if [ "$AXI_MODE" = door ]; then
  node lab/door.mjs >"$LAB_DIR/door.log" 2>&1 & pids="$pids $!"
  while [ ! -s "$LAB_DIR/door.address" ]; do sleep 0.1; done
fi
node lab/server.ts >"$LAB_DIR/server.log" 2>&1 & pids="$pids $!"
until grep -q "lab ready" "$LAB_DIR/server.log" 2>/dev/null; do sleep 0.1; done
node lab/measure.mjs
