# 在鸿蒙手机、平板和二合一设备上使用 WZ Clash

本页对应 **HarmonyOS NEXT 原生 HAP**。使用的是 `VpnExtensionAbility` 与应用自带的 Mihomo。支持 Android 应用且具备 VpnService 的旧设备可试用 APK，兼容性需以具体设备为准。

## 选择安装方式

| 场景 | 需要的文件和条件 |
| --- | --- |
| DevEco Studio 模拟器 | 未签名的调试 HAP，包含 x86_64 与 ARM64 原生库。先确认模拟器系统镜像是兼容的 HarmonyOS 版本。 |
| 手机或平板真机 | 与应用包名、开发者、目标设备相匹配的调试签名。未签名 HAP 不能在零售设备上直接安装。 |
| 已有自己的发布证书 | 由相应开发团队配置签名及分发，调试包不能直接作为商店发行包。 |

### 模拟器安装

打开 DevEco Studio 的 Device Manager，创建手机或平板模拟器并等到进入桌面。按需要完成华为要求的账号与镜像许可步骤。把下载并校验的调试 HAP 拖入模拟器，或在已配置 hdc 的终端中执行以下命令。保持只连接一个目标，多个目标时用 `hdc -t 设备标识` 指定设备。

```text
hdc list targets
hdc install -r WZ-Clash-2.4.0-HarmonyOS-unsigned.hap
hdc shell aa start -a EntryAbility -b app.wz.clash
```

如果模拟器没有 VPN 能力，可检查界面、订阅与预连接测试；接管系统流量和后台恢复仍要在支持此能力的设备验证。[华为模拟器说明](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/ide-emulator-command-line/)

### 真机安装

**优先使用 DevEco Studio 自动签名。** 以下流程从源码构建，适合拥有开发者账号的个人测试。准备 DevEco Studio、HarmonyOS SDK 及 Native 组件、Node.js 24、Python 3 和 Go 1.27。构建验证使用 HarmonyOS 6.1.1 SDK。最低兼容 API 为 12。

1. 在 WZ-Clash 源码根目录执行 `npm ci --ignore-scripts`，再执行 `node scripts/fetch-core.mjs --geo-only`。
2. 设置环境变量 `OHOS_NATIVE_HOME`，指向 SDK 里的 `default/openharmony/native`，其中应有 `llvm` 与 `sysroot`。确认终端可找到 `go` 和 `python`。执行 `python ports/harmony/build.py`，等待生成本地页面、图标和原生静态库。
3. 用 DevEco Studio 打开 `ports/harmony`，等待工程同步。若需使用自己的包名，请把下面三处的 `app.wz.clash` 改为同一个新值。只改第一处会导致无法启动 VPN 或路由循环。

| 位置 | 用途 |
| --- | --- |
| `AppScope/app.json5` 的 bundleName | 应用身份 |
| `entry/src/main/ets/pages/Index.ets` 的 Want | 启动、停止同一个应用的 VPN 扩展 |
| `entry/src/main/ets/Vpn.ets` 的 blockedApplications | 排除 WZ 自己发出的连接 |

4. 打开手机开发者模式和 USB 调试，用数据线连接并确认授权。在 DevEco Studio 选择该设备，在 Project Structure → Signing Configs 中选择自动签名。若需要手动签名，按华为指引为设备登记 UDID，使用同一应用和开发者匹配的调试证书、调试 Profile 和密钥库。
5. 选择 entry 模块并点击 Run。第一次点「连接」时确认系统 VPN 请求。若证书或设备不匹配，回到签名设置修正。不要在公开 Issue 或聊天里提供个人密钥、证书密码或订阅 URL。

已有匹配调试材料时，也可以按[华为命令行签名文档](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/ide-command-line-building-app/)给调试 HAP 签名再安装。签名规则见[华为调试概述](https://developer.huawei.com/consumer/cn/doc/app/agc-help-debug-overview-0000001955332054/)和[调试证书与设备绑定](https://developer.huawei.com/consumer/cn/doc/App/agc-help-releasefaq-0000001110342644/)。

## 确认能用

1. 在「订阅」中导入自己的链接，核对节点数量。订阅 API 密钥与晚照云的模型 API 密钥用途不同。
2. 在「代理」→「前置节点」先测延迟，再选择一个节点并应用。需要落地时选择单独的 ISP 或另一个订阅节点。
3. 选择规则、全局或 TUN 模式，点击「连接」。待状态变为「系统 VPN 已接入」，在另一个应用里访问由所选线路处理的站点。节点延迟正常只证明该节点能通过测试。
4. 记录前置节点、当前落地及下载变化。把 WZ 放到后台再复测。最后回到 WZ 点「断开连接」，检查系统 VPN 图标消失，普通网络恢复。
5. 如出现导入失败，先核实输入的是 Clash/Mihomo 链接，避免将返回登录页或到期提示的链接当作正常订阅。连接失败时检查 VPN 授权、其他 VPN 占用、节点和 DNS。

[晚照云中转站](https://sub.wanzhao.top/) 提供 AI 模型 API 接入。可以先到[模型广场](https://sub.wanzhao.top/model-plaza)比较模型与价格，使用 WZ Clash 无需注册。
