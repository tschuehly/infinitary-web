#!/bin/sh
# Lab only: one infinitary-axi call as the real launcher pays for it on this
# Mac (shell, curl TLS 1.3, the door's lsof and ps), then the stand-in's answer.
"$(dirname "$0")/door-call.sh" "$@" >/dev/null || exit 1
exec node "$(dirname "$0")/../test/standin/infinitary-axi.mjs" "$@"
