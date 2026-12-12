# 在 Windows 上构建 WZ Clash

主仓库包含桌面应用和原生服务源码。上游内核、地理数据库、原生二进制文件、构建产物和用户数据不进入 Git 历史。

## 准备桌面环境

使用 Windows x64、Node.js 24、npm 和 PowerShell 7。先在仓库根目录安装依赖并取回资源。

```powershell
npm ci
npm run core:fetch
npm run build
npm run test:isolated
```

- `npm run core:fetch` 校验 [Mihomo 固定版本](../scripts/mihomo-lock.json) 的压缩包和可执行文件摘要，再依据 [MetaCubeX 地理数据发布记录](https://github.com/MetaCubeX/meta-rules-dat/releases/tag/latest) 校验四个数据文件。全部验证后才写入本地 `resources`。地理数据会随上游更新，构建记录保存在本地的 `resources/manifest.json`。
- 如果 npm 的 Electron 下载环节失败，安装好其余依赖后可运行 `node scripts/install-electron.mjs`。此脚本使用已安装 Electron 包内的校验值。
- 隔离测试使用独立临时目录、内存代理适配器和本地测试服务，并跳过四个会写入临时 Windows 注册表项的测试。直接运行 `npm test` 会包含这些测试。

## 运行界面检查

```powershell
npm run build
$env:WZ_SMOKE = '1'
try {
    npx --no-install electron .
} finally {
    Remove-Item Env:WZ_SMOKE -ErrorAction SilentlyContinue
}
```

该模式在隐藏窗口里使用测试数据。交互开发可在设置 `$env:WZ_UI_REVIEW = '1'` 后运行 `npm run dev`，退出后移除此环境变量。普通的开发模式可以访问当前 Windows 用户的真实配置，不要在同一份真实配置上同时运行多个客户端。

## 可选的 Windows 服务

完整的发行包需要这一步。使用 Rust 1.95 或兼容的新版本、Visual Studio 的 C++ 桌面构建工具和 Windows SDK。以下命令只编译和整理服务文件，不注册系统服务。

```powershell
cargo +1.95 build --release --locked --manifest-path native/service/Cargo.toml --target-dir .work/native-target --features standalone,client --bin clash-verge-service --bin clash-verge-service-install --bin clash-verge-service-uninstall --bin wz-service-client
node scripts/package-service.mjs
```

不要将 Rust 的 `test` 或 `development-channel` 特性用于生产安装包。若要给自行编译的服务程序签名，应在 `package-service.mjs` 生成服务清单前对构建输出签名。原生服务的来源及修改见 [UPSTREAM.md](../native/service/UPSTREAM.md)。

## 发行与签名

桌面开发和隔离回归无需发布者私钥。发行包默认要求签名。仓库内的 `assets/wz-clash-signing.cer` 是公开验证证书，不含私钥，不能用于冒充原发布者签名。无需把它加入 Windows 受信任的根证书库。

如果要发行自己的构建，请在自己的构建机上使用有权使用的 RSA 代码签名证书。Windows SDK 应包含 x64 版 SignTool，签名脚本通过当前用户的个人证书库选择与公钥匹配的证书。在独立的发行工作目录里替换 `assets/wz-clash-signing.cer` 为对应的 DER 公钥证书。不要将私钥、PFX 或签名口令放进项目。

```powershell
npm run package
npm run verify:isolated
pwsh -File scripts/verify-signatures.ps1 -Files release/WZ-Clash-2.4.0-Setup.exe
```

安装包校验会解出应用、核对签名清单和 Electron 安全开关并启动隐藏测试窗口。独立签名检查对照本地公钥，Windows 系统是否信任该发布者是另一项结果。程序不自动修改 Windows 证书信任。

## 数据与反馈

主配置、快照和新增日志通过 [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) 使用 Windows 用户密钥保护。运行中的内核仍需处理明文配置，同一用户下的其他程序也可能访问相关数据。请不要在公开 Issue 中提交配置、真实订阅链接或原始日志。

赞赏功能默认隐藏。需要时可以在自己的发行工作目录里放置一份 `assets/reward.png`、`reward.jpg`、`reward.jpeg` 或 `reward.webp`，构建时会使用本地图片。这些资源默认排除在 Git 之外。
