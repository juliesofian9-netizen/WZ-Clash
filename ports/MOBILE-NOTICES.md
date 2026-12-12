# Third-party software in the WZ Clash 2.4.0 ports

The new ports use the same GPL-3.0-only WZ Clash code and the upstream [Mihomo v1.19.33 source](https://github.com/MetaCubeX/mihomo/tree/v1.19.33). The Windows binary description in the root notices concerns the Windows target.

- Linux and macOS desktop packages contain the matching upstream executables, verified against release digests before packaging. Electron 45.3.3 supplies the desktop runtime. The macOS archive has an ad hoc signature.
- The Android package contains WZ's descriptor launcher, a source build of Mihomo with the upstream cmfa and with_gvisor build tags, and a small Go program using Mihomo's subscription converter. The Android ARM64 target uses GOOS=android. The x86_64 emulator target uses the static Linux ABI and CGO_ENABLED=0. The launcher is statically linked with [musl](https://musl.libc.org/copyright.html). No system application list is requested.
- The Apple Network Extension and HarmonyOS projects import the same Go module through a C archive. The module versions, checksums and upstream protobuf replacement are recorded in ports/mobile/engine/go.mod and go.sum.
- The WebView renderer includes [@noble/hashes](https://github.com/paulmillr/noble-hashes) v1.8.0 under the MIT license and [fflate](https://github.com/101arrowz/fflate) under the MIT license. The remaining renderer dependencies are listed in the root notices.

Source downloads use the pinned Go module above. No signing keys, profiles or deployment credentials belong in Git. The license texts for the launcher and added JS libraries are under [licenses](licenses/). Review all license notices, including geodata, before redistribution.
