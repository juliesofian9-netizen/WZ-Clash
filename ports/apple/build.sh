#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
node ../mobile/build.mjs
mkdir -p Geo build/headers
cp ../../resources/*.dat ../../resources/*.mmdb Geo/
cp ../mobile/engine/WZEngine.h build/headers/
mkdir -p App/Assets.xcassets/AppIcon.appiconset
sips -z 1024 1024 ../../assets/icon.png --out App/Assets.xcassets/AppIcon.appiconset/WZ.png
echo '{"images":[{"filename":"WZ.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}' > App/Assets.xcassets/AppIcon.appiconset/Contents.json
echo '{"info":{"author":"xcode","version":1}}' > App/Assets.xcassets/Contents.json
buildslice() {
  local sdk="$1" arch="$2" triple="$3" dest="$PWD/build/$1-$2.a"
  local sysroot="$(xcrun --sdk "$sdk" --show-sdk-path)"
  local flags="-target $triple -isysroot $sysroot"
  local goos=ios
  if [[ "$sdk" == macosx ]]; then goos=darwin; fi
  (cd ../mobile/engine
    CGO_ENABLED=1 GOOS="$goos" GOARCH="$arch" CC="$(xcrun --sdk "$sdk" --find clang)" CGO_CFLAGS="$flags" CGO_LDFLAGS="$flags" \
      go build -mod=mod -tags with_gvisor -trimpath -buildmode=c-archive -ldflags '-s -w -X github.com/metacubex/mihomo/constant.Version=v1.19.33' -o "$dest" ./bridge)
}
if [[ "${1:-}" == macos ]]; then
  buildslice macosx arm64 arm64-apple-macos13.0
  buildslice macosx amd64 x86_64-apple-macos13.0
  xcrun lipo -create build/macosx-*.a -output build/libWZMac.a
  xcodegen generate --spec mac.yml
  xcodebuild -project WZMac.xcodeproj -scheme WZMac -configuration Release -destination 'generic/platform=macOS' -derivedDataPath build/MacDerived CODE_SIGNING_ALLOWED=NO build
  if [[ -n "${WZ_TEAM:-}" ]]; then
    xcodebuild -project WZMac.xcodeproj -scheme WZMac -configuration Release -destination 'generic/platform=macOS' -archivePath build/WZMac.xcarchive DEVELOPMENT_TEAM="$WZ_TEAM" WZ_ID="${WZ_ID:-app.wz.clash.mac}" archive
  fi
  exit 0
fi
if [[ "${WZ_ENGINE_CACHE:-}" != hit ]]; then
  buildslice iphoneos arm64 arm64-apple-ios16.0
  buildslice iphonesimulator arm64 arm64-apple-ios16.0-simulator
  if [[ "${WZ_SIM_ARM64_ONLY:-}" == 1 ]]; then
    cp build/iphonesimulator-arm64.a build/simulator.a
  else
    buildslice iphonesimulator amd64 x86_64-apple-ios16.0-simulator
    xcrun lipo -create build/iphonesimulator-*.a -output build/simulator.a
  fi
fi
if test -d WZEngine.xcframework; then mv WZEngine.xcframework "build/previous-$(date +%s).xcframework"; fi
xcodebuild -create-xcframework -library build/iphoneos-arm64.a -headers build/headers -library build/simulator.a -headers build/headers -output WZEngine.xcframework
xcodegen generate --spec lite.yml
if [[ "${1:-}" == lite || "${1:-}" == both ]]; then
  xcodebuild -project WZLite.xcodeproj -scheme WZLite -configuration Release -destination 'generic/platform=iOS' -derivedDataPath build/Lite CODE_SIGNING_ALLOWED=NO build
  mkdir -p build/ipa/Payload
  ditto build/Lite/Build/Products/Release-iphoneos/WZLite.app build/ipa/Payload/WZLite.app
  ditto -c -k --keepParent build/ipa/Payload build/WZ-Clash-iOS-Lite.ipa
  if [[ "${1:-}" == lite ]]; then exit 0; fi
fi
xcodegen generate
xcodebuild -project WZClash.xcodeproj -scheme WZClash -configuration Release -destination 'generic/platform=iOS' -derivedDataPath build/DerivedData CODE_SIGNING_ALLOWED=NO build
if [[ -n "${WZ_TEAM:-}" ]]; then
  xcodebuild -project WZClash.xcodeproj -scheme WZClash -configuration Release -destination 'generic/platform=iOS' -archivePath build/WZClash.xcarchive DEVELOPMENT_TEAM="$WZ_TEAM" WZ_ID="${WZ_ID:-app.wz.clash}" archive
fi
