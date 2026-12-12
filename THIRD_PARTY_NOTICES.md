# Third-party notices

WZ Clash is distributed under [GPL-3.0-only](LICENSE). This repository contains the desktop source and the source of the modified Windows service.

## Native components

- [Clash Verge Service IPC](https://github.com/clash-verge-rev/clash-verge-service-ipc) v2.7.7. The modified source, upstream revision and original license are preserved in [native/service](native/service/UPSTREAM.md) and [native/service/LICENSE](native/service/LICENSE). The Windows service name, IPC channel and desktop client were adapted for WZ Clash.
- [Mihomo](https://github.com/MetaCubeX/mihomo) is a separate GPL-3.0 core. The build script fetches the Windows amd64 compatible release. See the [pinned archive and executable hashes](scripts/mihomo-lock.json) and [corresponding source](https://github.com/MetaCubeX/mihomo/tree/v1.19.33). The executable is not committed here.
- The build script fetches geographic data from [MetaCubeX/meta-rules-dat](https://github.com/MetaCubeX/meta-rules-dat). These replaceable data files are not included in the repository. Consult each database's upstream terms and attribution requirements before redistributing a binary package.

## Windows distribution

The Windows installer includes the unmodified [Mihomo v1.19.33 binary](https://github.com/MetaCubeX/mihomo/releases/tag/v1.19.33). The matching [Mihomo source archive](https://github.com/MetaCubeX/mihomo/archive/refs/tags/v1.19.33.tar.gz) and [WZ Clash source, including the service](https://github.com/juliesofian9-netizen/WZ-Clash/tree/v2.4.0) are available at no charge. The repository's build instructions describe how to supply an optional local appreciation image. The installer includes that image.

This product includes GeoLite Data created by MaxMind, available from [MaxMind](https://www.maxmind.com/). The Country database is customized upstream. See [MetaCubeX's data sources](https://github.com/MetaCubeX/meta-rules-dat) and the [GeoLite End User License Agreement](https://www.maxmind.com/en/geolite/eula), which incorporates [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Use these data subject to those terms, including the privacy and attribution requirements. Keep data current and remove outdated copies within 30 days of a new release. The installer records the sources and digests in `resources/core/manifest.json`.

## Desktop dependencies

The npm lockfile identifies the resolved packages. See the following upstream projects for license texts and notices.

- [Electron](https://github.com/electron/electron) and [React / React DOM](https://github.com/facebook/react), MIT. Retain Electron's license and Chromium third-party notices with packaged distributions.
- [Lucide](https://github.com/lucide-icons/lucide), ISC and the upstream notices for icons derived from Feather.
- [yaml](https://github.com/eemeli/yaml), ISC.
- [fflate](https://github.com/101arrowz/fflate) and [https-proxy-agent](https://github.com/TooTallNate/proxy-agents), MIT.
- [quickjs-emscripten](https://github.com/justjake/quickjs-emscripten) and [QuickJS](https://bellard.org/quickjs/), MIT. See the selected WebAssembly variant in the lockfile.

Before distributing a build, retain the relevant copyright and license notices and supply the corresponding source for the GPL components included in that build.
