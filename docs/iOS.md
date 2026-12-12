# 在 iPhone 和 iPad 上使用 WZ Clash

先决定是否希望其他应用也走 WZ。只有完整版能申请系统 VPN。两个版本都沿用 WZ Clash 的订阅、选点、独立落地与端口设置，设备之间不自动同步密钥和订阅。

| 需求 | 选择 | 安装条件 |
| --- | --- | --- |
| 让支持系统 VPN 的流量按订阅规则分流 | WZClash 完整版，带 Packet Tunnel | Mac 和 Xcode，具有对应权限的开发团队，主程序与扩展均有匹配的签名与描述文件 |
| 只在支持手填代理的应用中使用 | WZLite 本机代理版 | 给 IPA 重新签名，或用个人 Apple 账户在 Xcode 构建安装 |

**未签名 IPA 不能直接点开安装。** Lite 不含 Network Extension，切到后台以后可能被系统挂起。它不会在状态栏显示 VPN 标志。普通个人签名不能替代完整版所需的扩展授权。

## 安装完整版

1. 使用 Mac，准备 Xcode、XcodeGen、Node.js 24、Go 1.27 和 Git。在 Xcode 中添加自己的 Apple 开发团队和测试设备。
2. 在 **WZ-Clash 源码根目录** 执行以下命令。脚本下载公开的地理数据库并核对摘要，编译设备与模拟器静态库，生成 Xcode 项目，先执行一次不签名的构建检查。

```bash
npm ci --ignore-scripts
node scripts/fetch-core.mjs --geo-only
bash ports/apple/build.sh
open ports/apple/WZClash.xcodeproj
```

3. 在项目的 Build Settings 中将用户自定义设置 `WZ_ID` 改成团队已注册的唯一标识，`WZ_GROUP` 使用自己注册的 App Group。主应用和 Packet 的 Bundle ID 应分别为 `$(WZ_ID)` 和 `$(WZ_ID).Packet`。先选中正确的开发团队，然后在两个目标的 Signing & Capabilities 中检查同一 App Group、Keychain Sharing 和 Network Extensions 的 Packet Tunnel 权限。签名文件必须包含对应权限。
4. 用数据线连接测试机，按系统提示开启开发者模式并信任电脑。在 Xcode 选择 **WZClash** 方案和真机，点运行。首次点「连接」时允许添加 VPN 配置。若提示缺少权限，先检查两个目标的签名和能力，不能靠重复点击「连接」解决。
5. 完成下方的首次连接检查。模拟器可验证界面和导入，系统 VPN 的接管、后台与断开请以已签名真机为准。

参考 [Apple 的 Network Extension 配置说明](https://developer.apple.com/documentation/xcode/configuring-network-extensions/) 和 [Packet Tunnel Provider 接口说明](https://developer.apple.com/documentation/networkextension/nepackettunnelprovider)。

## 安装 Lite

**已有 Lite IPA 和 Windows 电脑**。先核对发布页公布的 SHA-256。按 [AltStore Classic 的 Windows 安装指南](https://faq.altstore.io/altstore-classic/how-to-install-altstore-windows) 配置 AltServer 和 AltStore。在手机的 AltStore 中打开 My Apps，点加号选择 Lite IPA，按引导用自己的 Apple 账户签名。此方法依赖第三方工具，未在真实 Apple 账户上验证。不要用它替换完整版的 VPN 扩展签名。

**有 Mac 和 Xcode**。在上述构建步骤中改用以下两条命令生成并打开 Lite 项目，选择个人团队及唯一 Bundle ID，运行到自己的设备。

```bash
bash ports/apple/build.sh lite
open ports/apple/WZLite.xcodeproj
```

使用免费 Personal Team 时，个人设备的描述文件通常在 7 天后到期，需要重新签名。详见 [Apple 账户限制](https://developer.apple.com/help/account/basics/about-your-developer-account) 和 [AltStore 刷新说明](https://faq.altstore.io/altstore-classic/your-altstore)。

## 首次连接检查

1. 在「订阅」粘贴自己的 Clash 或 Mihomo 链接，点「导入」。应出现厂家名称和节点数，至少勾选一家。
2. 在「代理」进入「前置节点」，点「延迟测试」，选一个可用节点并应用。使用订阅节点作为落地时，前置和落地要分别选择不同的节点。
3. 完整版选「规则」或「TUN」并连接。系统批准 VPN 后，应看到「系统 VPN 已接入」。用另一个应用访问应由订阅代理的站点，检查能否加载。使用「规则」时，订阅允许的直连请求仍可能走直连。
4. Lite 点「连接」，确认页面显示「本机端口已就绪」。点「复制地址」，在支持手动填写 HTTP 或 SOCKS5 代理的客户端里填入 `127.0.0.1` 和页面实际显示的端口。需要固定端口时先断开，再去「设置」修改。不能把这个地址当作其他设备可访问的局域网代理。
5. 在 Lite 中先取消其他客户端的手动代理，再断开 WZ。完整版断开后核对系统 VPN 已结束，再检查普通网络。若断开后仍提示代理不可用，请先排查是否还有手动填写的代理。

[晚照云模型广场](https://sub.wanzhao.top/model-plaza) 可以查看模型与调用价格。[查看 API 接入示例](https://sub.wanzhao.top/#connection-example)。WZ Clash 本身无需晚照云账号或 API 密钥。
