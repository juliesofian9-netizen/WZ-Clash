#!/usr/bin/env bash
# A disposable public CI runner, with no signing files or private profiles.
set -euo pipefail
root="$PWD"
out="$root/.work/harmony"
mkdir -p "$out"
node scripts/fetch-core.mjs --geo-only
cd "$RUNNER_TEMP"
# The independent ErBWs/ohos-sdk mirror splits the Huawei CLI into two
# release assets. Pin both transport digests and never execute remote scripts.
base=https://github.com/ErBWs/ohos-sdk/releases/download/6.1.1.280/ohos-sdk-linux-amd64.tar.gz
for part in aa ab; do curl -fLsS --retry 3 "$base.$part" -o "sdk.$part"; done
echo 'c9bc62586835cb952094349dfd5857a7387d80b34e72562ab8e930aa9bdae02b  sdk.aa' | sha256sum -c -
echo 'fb964dc01cd385abc9f4d19eb96fa69f841e3a64b87ac94508ae48a8268cee06  sdk.ab' | sha256sum -c -
cat sdk.aa sdk.ab | tar -xzf -
export HOS_SDK_HOME="$RUNNER_TEMP/command-line-tools/sdk"
export OHOS_NATIVE_HOME="$HOS_SDK_HOME/default/openharmony/native"
export DEVECO_SDK_HOME="$HOS_SDK_HOME"
export OHOS_NDK_HOME="$HOS_SDK_HOME/default/openharmony"
export PATH="$RUNNER_TEMP/command-line-tools/bin:$PATH"
cat "$HOS_SDK_HOME/default/sdk-pkg.json" | tee "$out/sdk.txt"
cd "$root"
ls "$OHOS_NATIVE_HOME/sysroot/usr/include" | head -15 || true
python3 ports/harmony/build.py
cd ports/harmony
ohpm install
hvigorw --mode module -p module=entry@default -p product=default -p buildMode=debug assembleHap --no-daemon
find entry/build -name '*.hap' -print -exec cp {} "$out" \;
test -n "$(find "$out" -name '*.hap' -print -quit)"
