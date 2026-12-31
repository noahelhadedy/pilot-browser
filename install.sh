#!/bin/bash
# Pilot installer for macOS and Linux. Safe to run again, e.g. to add another profile or browser.
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js is missing. Install it from https://nodejs.org (LTS), then run this again."; exit 1; }
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 18 ] || { echo "Node.js 18 or newer is needed (you have $("$NODE" -v))."; exit 1; }
exec "$NODE" "$(cd "$(dirname "$0")" && pwd)/install.mjs" "$@"
