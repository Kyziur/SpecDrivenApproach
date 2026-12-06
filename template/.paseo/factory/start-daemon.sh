#!/bin/sh
# Factory daemon start: enforce the provider config, forward the local Hub, then run the stock Paseo entrypoint.
set -e
gosu paseo node /usr/local/lib/sdd-factory/configure-daemon.mjs
# Paseo accepts plain HTTP only for a loopback Hub origin: forward localhost:3000 to the machine's Hub container.
if [ -n "${HUB_UPSTREAM:-}" ]; then
  gosu paseo socat TCP-LISTEN:3000,bind=127.0.0.1,reuseaddr,fork "TCP:${HUB_UPSTREAM}" &
fi
exec /usr/local/bin/paseo-docker-entrypoint "$@"
