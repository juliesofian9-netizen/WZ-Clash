# WZ Clash

> **多端测试分支** · [iPhone / iPad 使用与签名](docs/iOS.md) · [HarmonyOS NEXT 使用与签名](docs/HarmonyOS.md) · [平台构建记录](https://github.com/juliesofian9-netizen/WZ-Clash/actions/workflows/ports-qa.yml?query=branch%3Aqa%2Fports-240)
>
> iOS、原生鸿蒙和 Mac 的 Network Extension 工程还在验证。调试构建可能需要专用的签名和设备授权。日常使用请从[正式发布页](https://github.com/juliesofian9-netizen/WZ-Clash/releases/tag/v2.4.0)选择已验收的系统版本。切换分支时请保留自己的配置和密钥库。

Windows 桌面代理客户端，基于 Mihomo。先测延迟再选节点，支持多订阅、链式落地和 TUN 模式。

**[下载 Windows x64 安装包 · v2.4.0 ↓](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-Setup.exe)**　·　[全部版本与校验值](https://github.com/juliesofian9-netizen/WZ-Clash/releases)　·　[构建指南](docs/BUILD.md)

下载 `WZ-Clash-2.4.0-Setup.exe`，双击并按提示安装。首次打开后去「订阅」添加自己的链接，再回「代理」点「连接」。无需安装 Node.js 或 Rust。

## 晚照云中转站

**同一段代码，想让不同的 AI 各审一遍？**

在[晚照云中转站](https://sub.wanzhao.top/)创建 API 密钥，把接入地址和密钥填进你常用的 AI 工具，就能按任务选择 GPT、Claude、Gemini 等系列模型。选模型前可以先比较价格，调用后可以逐条查看 Token 用量和费用。

**[逛逛模型广场 →](https://sub.wanzhao.top/model-plaza)**　·　[看接入示例](https://sub.wanzhao.top/#connection-example)　·　[进入晚照云](https://sub.wanzhao.top/)

可用模型以账号分组为准。WZ Clash 可独立使用，无需注册晚照云。

## 安装与升级

- 在 [Releases](https://github.com/juliesofian9-netizen/WZ-Clash/releases) 页展开 **Assets**，选择以 `Setup.exe` 结尾的文件。GitHub 自动提供的两个 Source code 压缩包供开发者使用。
- Windows 可能显示「未知发布者」，因为此版本使用项目自签证书。请先对照版本说明中的 SHA-256 核验安装包。无需导入根证书或关闭系统防护。
- 升级前先断开连接，从托盘退出 WZ Clash，再运行安装包。使用原 Windows 账户和原安装位置，可沿用已保存的配置。

![WZ Clash 代理页，夜间主题](docs/proxy-night.png)

## 选择线路

1. 打开「订阅」，添加 Clash 或 Mihomo 订阅链接。勾选多个来源时，主订阅提供 DNS 和分流规则，其他来源补充节点。
2. 进入「代理」→「前置节点」。用「更新节点」刷新订阅，或直接对缓存节点执行「延迟测试」。可以搜索、按延迟排序、筛选异常节点，以及单独重测。
3. 选择指定节点、按优先级、自动选择或订阅策略组，点击「应用」。测速在独立的本地内核中执行，不会替换当前连接。
4. 选择连接模式后点击「连接」。规则和全局模式会先进行线路验证。断开时，客户端会尝试恢复接入前的代理设置。

![选择节点前的延迟测试](docs/node-selection.png)

截图使用本地测试订阅，毫秒数仅展示结果样式。测速会产生网络流量，单节点测试无法代表整个链路的实际延迟。

## 自定义落地

点右上角「落地代理」→「添加落地代理」。

- **导入 ISP** 支持手动填入或粘贴 SOCKS5、HTTP、HTTPS 代理，也支持动态住宅网关和流量提取 API。服务商的网页登录在外部浏览器完成。请只在客户端填写代理凭据。
- **使用订阅节点** 可以从已导入的订阅中选择具体节点。来源和节点按引用保存，前置和落地应使用不同节点。

保存后勾选出口，按需要排序或自动选择，再点「应用」。出口切换影响新请求，现有连接中断后可能需要重试。

## TUN 与系统设置

在断开状态下选择 TUN，可按提示安装或修复 Windows 服务。该操作需要管理员授权。服务就绪后仍须点击「连接」。设置页可指定本机端口和内核 DNS。主窗口支持日间、夜间和跟随系统三种显示方式。

## 获取源码并开发

需要 Windows x64、Node.js 24 和 npm。编译可选的原生服务需要 Rust 1.95 或兼容的新版本以及 MSVC 构建工具。

```powershell
git clone https://github.com/juliesofian9-netizen/WZ-Clash.git
Set-Location WZ-Clash
npm ci
npm run core:fetch
npm run build
npm run test:isolated
```

在日常使用的电脑上做调试时，请先阅读[隔离运行和打包指南](docs/BUILD.md)。源码仓库不附带用户配置、真实订阅、个人赞赏码或签名私钥。Mihomo 和地理数据库由构建脚本从公开上游获取并校验，原生服务源码位于 [native/service](native/service)。

## 报告问题

欢迎提交可复现步骤、Windows 版本、客户端版本和预期行为。请先移除订阅链接、代理密码、令牌、地址及可识别个人信息。请勿附上配置库或原始日志。

项目按 [GPL-3.0-only](LICENSE) 发布。原生服务基于 Clash Verge Service IPC，具体版本和改动见[上游说明](native/service/UPSTREAM.md)。
