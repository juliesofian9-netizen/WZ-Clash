# WZ Clash

把几个订阅放在一起，先测延迟，再选前置和落地。WZ Clash 自带 Mihomo，支持规则分流、节点优先级与自动切换。

## 下载 2.4.0

| 系统 | 安装包 | 连接方式与测试范围 |
| --- | --- | --- |
| Windows 64 位 | [下载 EXE](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-Setup.exe) | 系统代理或 TUN。原安装包保持不变，已复测解包后的程序和界面。 |
| Android 手机、平板 | [下载 APK](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-Android.apk) | 通过系统 VPN 接入。含 ARM64 和 x86_64，在 Android 11 x86_64 模拟器验证了前后台收发和断开。 |
| Mac | [Apple 芯片](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-macOS-arm64.zip) · [Intel](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-macOS-x64.zip) | 桌面系统代理版。两种架构均测试了界面和本地代理链路。临时签名，未做 Apple 公证，系统可能阻止运行。 |
| Ubuntu / Debian 系 | [x64](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-Linux-x64.deb) · [ARM64](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-Linux-arm64.deb) | GNOME 桌面代理。两种架构都在 Ubuntu 24.04 上通过安装与界面测试，TUN 在隔离网络环境验证。 |

[全部安装包](https://github.com/juliesofian9-netizen/WZ-Clash/releases/tag/v2.4.0) · [SHA-256 校验清单](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-SHA256SUMS.txt) · [安装、升级与常见问题](docs/PLATFORMS.md) · [开源构建指南](docs/BUILD.md)

**iOS、iPadOS 和 HarmonyOS NEXT 正在单独测试。** [iPhone 与 iPad 使用说明](https://github.com/juliesofian9-netizen/WZ-Clash/blob/qa/ports-240/docs/iOS.md) · [原生鸿蒙使用说明](https://github.com/juliesofian9-netizen/WZ-Clash/blob/qa/ports-240/docs/HarmonyOS.md) · [测试分支](https://github.com/juliesofian9-netizen/WZ-Clash/tree/qa/ports-240)。完整版需要匹配的签名和系统 VPN 授权。未通过真机验收的 IPA、HAP 和 Mac 网络扩展没有列入本次正式下载。

## 晚照云中转站

**写完代码，换个模型检查一下。** 在[晚照云](https://sub.wanzhao.top/)创建 API 密钥，把接入地址填入常用 AI 工具，就可以按任务选择 GPT、Claude、Gemini 等系列模型。先到[模型广场](https://sub.wanzhao.top/model-plaza)比较可用型号与价格，再按[接入示例](https://sub.wanzhao.top/#connection-example)完成第一次调用。用量和费用可在账户中查看。

模型可用性以账号分组为准。WZ Clash 不需要注册晚照云。请将代理订阅链接和模型 API 密钥分别保存在对应的应用中。

## 第一次连接

1. 在「订阅」粘贴 Clash 或 Mihomo 订阅链接。多选厂家时，主订阅提供 DNS 与分流规则，同名节点保留各自来源。
2. 在「代理」打开「前置节点」，点「延迟测试」。选定节点后点「应用」，也可以多选后调整优先级。
3. 选择规则或全局并连接。安卓首次连接需要允许系统 VPN。断开后确认网络恢复。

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

Windows 版在断开状态下选择 TUN，可按提示安装或修复 Windows 服务。该操作需要管理员授权。服务就绪后仍须点击「连接」。设置页可指定本机端口和内核 DNS。主窗口支持日间、夜间和跟随系统三种显示方式。

## 获取源码并开发

构建 Windows 版需要 Windows x64、Node.js 24 和 npm。Android、Mac 和 Linux 的构建步骤见[多端构建](docs/BUILD.md#多端构建)。编译可选的原生服务需要 Rust 1.95 或兼容的新版本以及 MSVC 构建工具。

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

欢迎提交可复现步骤、系统与芯片架构、客户端版本和预期行为。请先移除订阅链接、代理密码、令牌、地址及可识别个人信息。请勿附上配置库或原始日志。

项目按 [GPL-3.0-only](LICENSE) 发布。原生服务基于 Clash Verge Service IPC，具体版本和改动见[上游说明](native/service/UPSTREAM.md)。
