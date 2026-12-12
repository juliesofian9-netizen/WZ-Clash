#!/bin/bash
set -euo pipefail
root="$PWD"; out="$root/.work/apple"
mkdir -p "$out"
xcodebuild -version | tee "$out/xcode.txt"
command -v xcodegen || brew install xcodegen
node scripts/fetch-core.mjs --geo-only
(cd ports/mobile/engine && go test -tags with_gvisor . ./subscription)
bash ports/apple/build.sh both
cp ports/apple/build/WZ-Clash-iOS-Lite.ipa "$out/"
cd ports/apple
for target in WZLite WZClash; do
  xcodebuild -project "$target.xcodeproj" -scheme "$target" -configuration Release -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' -derivedDataPath build/Sim CODE_SIGNING_ALLOWED=NO ARCHS=arm64 build
done
cd "$root"
bash ports/ci/ios-smoke.sh
