#!/bin/bash
set -euo pipefail
root="$PWD"
out="$root/.work/apple"
mkdir -p "$out"
node ports/ci/fixture.mjs > "$out/fixture.txt" &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
for kind in iPhone iPad; do
  device=$(xcrun simctl list -j devices available | python3 -c 'import json,sys; print(next(x["udid"] for k,d in reversed(list(json.load(sys.stdin)["devices"].items())) if "iOS" in k for x in d if x["name"].startswith(sys.argv[1])))' "$kind")
  xcrun simctl boot "$device"
  xcrun simctl bootstatus "$device" -b
  for target in WZLite WZClash; do
    id=app.wz.clash
    if [[ "$target" == WZLite ]]; then id=app.wz.clash.lite; fi
    app="$root/ports/apple/build/Sim/Build/Products/Release-iphonesimulator/$target.app"
    cp ports/ci/acceptance.js "$app/acceptance.js"
    xcrun simctl install "$device" "$app"
    SIMCTL_CHILD_WZ_UI_TEST=1 xcrun simctl launch "$device" "$id"
    dir="$(xcrun simctl get_app_container "$device" "$id" data)/Documents"
    for _ in {1..110}; do
      if [[ -s "$dir/ui-result.json" ]]; then break; fi
      sleep 1
    done
    xcrun simctl io "$device" screenshot "$out/$kind-$target.png"
    test -s "$dir/ui-result.json" || { echo "No result from $kind $target"; exit 1; }
    cp "$dir/ui-result.json" "$out/$kind-$target.json"
    cat "$dir/ui-result.json"
    jq -e '.ok == true' "$dir/ui-result.json"
    if [[ "$target" == WZLite ]]; then
      port=$(jq -er '.port' "$dir/ui-result.json")
      curl -sSf --max-time 10 --proxy "http://127.0.0.1:$port" --noproxy '' http://203.0.113.77:8080/ | grep -F WZ-OK
    fi
    xcrun simctl terminate "$device" "$id"
  done
  xcrun simctl shutdown "$device"
done
