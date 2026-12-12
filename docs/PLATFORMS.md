# 安装与验证

先从 [WZ Clash 2.4.0](https://github.com/juliesofian9-netizen/WZ-Clash/releases/tag/v2.4.0) 下载与你的系统和芯片匹配的文件。核验时对照 [六个安装包的 SHA-256](https://github.com/juliesofian9-netizen/WZ-Clash/releases/download/v2.4.0/WZ-Clash-2.4.0-SHA256SUMS.txt)，原有 `SHA256SUMS.txt` 只列 Windows。GitHub 的自动源码归档对应最初的 Windows 版本标签，多端源码在本仓库的 [main](https://github.com/juliesofian9-netizen/WZ-Clash/tree/main)。

## Windows

选择 `Setup.exe`。升级前断开代理并从托盘退出，在原账户和原安装目录下运行安装包。使用项目自签证书，系统可能显示未知发布者。无需安装根证书或关闭安全防护。TUN 需要 WZ 服务或相应系统权限，点击一键安装并同意授权后仍要手动连接。

## Android 手机和平板

1. 下载 APK，建议 Android 8 或更高版本，保持 Android System WebView 更新。只支持 64 位 ARM 或 x86_64 设备。
2. 安装后在「订阅」粘贴自己的链接并确认导入，回「代理」选一个可用节点。手机底部和宽屏顶部均有「代理」「订阅」「设置」。
3. 点「连接」并确认系统 VPN 请求。规则、全局、直连和 TUN 均经 Android 的 VPN 服务。直连不使用订阅出口，TUN 使用规则分流。当前只接管 IPv4，未验证 IPv6。
4. 在其他应用中访问符合所选分流规则的站点。回到应用可查看流量、前置与落地。使用应用或常驻通知中的断开按钮，确认系统 VPN 已释放。

更换线路可能重建系统隧道，切换期间存在短暂的直连窗口。没有提供始终在线或断网保护。后台转发与定时刷新是两件事，订阅更新、流量接口刷新和自动重试需要应用界面处于活动状态。尚未在不同厂商的省电策略和 ARM64 手机实测。

## macOS

在「关于本机」查看芯片。M 系列选 arm64，Intel 选 x64。解压后将 WZ Clash.app 移到「应用程序」。应用是本地临时签名，未获 Apple 公证，系统可能拦截。遇到安全拦截请停止安装，核对来源，不要关闭系统安全保护。

正式 ZIP 使用当前网络服务的系统代理。原有代理使用认证或自动配置时，WZ 会拒绝覆盖。支持规则、全局和本机直连模式。系统 VPN 版本仍在[测试分支](https://github.com/juliesofian9-netizen/WZ-Clash/tree/qa/ports-240/ports/apple)中。请勿把普通 ZIP 当作带 Network Extension 的应用。

## Ubuntu 与 Debian 系桌面

在下载目录使用 `dpkg --print-architecture`。显示 `amd64` 时选 x64，显示 `arm64` 时选 ARM64。安装适合自己的一个包，例如 x64 使用以下命令。

```bash
sudo apt install ./WZ-Clash-2.4.0-Linux-x64.deb
wz-clash
```

应用从桌面会话启动，依赖 GNOME 的代理设置和已解锁的系统密钥环。安装包由包管理器设置 Chromium 沙箱的权限。无需以管理员身份运行桌面应用。TUN 需要系统提供虚拟网卡和路由权限，安装 DEB 不会自动把网络管理权限授予内核。权限不足时使用规则或全局模式。

## 验收范围

- Windows 公开安装包对应的程序完成了 21 项隐藏窗口检查。当前多端源码还执行了 131 项隔离回归。
- Android 发布 APK 已通过签名校验，在 Android 11 x86_64 模拟器实际建立 VPN，应用外请求在前台和后台均返回了本地测试响应，断开后核对了隧道和进程。平板界面使用同一模拟器切换视口验证。
- [Mac 双架构桌面检查](https://github.com/juliesofian9-netizen/WZ-Clash/actions/runs/48994187486)与 [Linux 双架构测试](https://github.com/juliesofian9-netizen/WZ-Clash/actions/runs/48994682846)中的桌面任务使用真实 Electron、Mihomo、测试订阅及本地 HTTP/SOCKS 链路。系统代理写入使用隔离适配器。Mac 测试针对应用代码，未验证下载后 Gatekeeper 放行。Linux CI 使用一次性测试身份安装同源构建，在独立网络命名空间验证 TUN 的 DNS 收发和关闭。
- 没有使用付费订阅或商业住宅 API。测速会产生流量，单一检测成功不代表所有目标网站均可达。

## 在测试中的平台

[iOS 与 iPadOS](https://github.com/juliesofian9-netizen/WZ-Clash/blob/qa/ports-240/docs/iOS.md) · [HarmonyOS NEXT](https://github.com/juliesofian9-netizen/WZ-Clash/blob/qa/ports-240/docs/HarmonyOS.md)。教程将真机、模拟器和个人签名的适用条件分开说明。尚未完成真机授权的版本只保留在多端测试分支。
