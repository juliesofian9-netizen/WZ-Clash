#!/bin/bash
set -euo pipefail
export WZ_SMOKE=1
if [[ "$RUNNER_OS" == Linux ]]; then
  # This is a new CI runner keyring, isolated from all user profiles.
  export XDG_RUNTIME_DIR="$(mktemp -d)"
  eval "$(printf 'wz-temporary-runner' | gnome-keyring-daemon --unlock --components=secrets)"
  export XDG_CURRENT_DESKTOP=GNOME
  node_modules/.bin/electron . --no-proxy-server --disable-gpu --password-store=gnome-libsecret
else
  node_modules/.bin/electron . --no-proxy-server --disable-gpu --use-mock-keychain
fi
node -e "const r=require('./evidence/source-ui-2.4.0/desktop-smoke.json');console.log(r); if(!r.ok||!r.liveProxyUnchanged)process.exit(1)"
