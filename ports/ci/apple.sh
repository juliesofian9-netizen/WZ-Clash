#!/bin/bash
set -euo pipefail
root="$PWD"; out="$root/.work/apple"
mkdir -p "$out"
xcodebuild -version | tee "$out/xcode.txt"
command -v xcodegen || brew install xcodegen
node scripts/fetch-core.mjs --geo-only
(cd ports/mobile/engine && go test -tags with_gvisor . ./subscription)
bash ports/apple/build.sh
cd ports/apple
xcodebuild -project WZClash.xcodeproj -scheme WZClash -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath build/Sim CODE_SIGNING_ALLOWED=NO ARCHS=arm64 build
cd "$root"
bash ports/apple/build.sh macos
