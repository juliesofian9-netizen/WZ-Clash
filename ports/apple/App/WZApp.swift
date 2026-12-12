import SwiftUI
import WebKit
import NetworkExtension
#if os(macOS)
import AppKit
#else
import UIKit
#endif

@main struct WZApp: App {
    @StateObject private var bridge = Bridge()
    var body: some Scene {
        WindowGroup {
            Content(bridge: bridge)
                .onOpenURL { url in bridge.open(url) }
        }
    }
}
#if os(macOS)
struct Content: NSViewRepresentable {
    @ObservedObject var bridge: Bridge
    func makeNSView(context:Context) -> WKWebView { bridge.create() }
    func updateNSView(_ view:WKWebView,context:Context) {}
}
#else
struct Content: UIViewRepresentable {
    @ObservedObject var bridge: Bridge
    func makeUIView(context: Context) -> WKWebView { bridge.create() }
    func updateUIView(_ view: WKWebView, context: Context) {}
}
#endif

final class Bridge: NSObject, ObservableObject, WKScriptMessageHandler, WKNavigationDelegate {
    private weak var view: WKWebView?
    private var queued: String?
    private var ready = false
    private let links: Set<String> = ["https://sub.wanzhao.top/","https://cliproxy.com/zh/sign-in/","https://cliproxy.com/zh/pricing/static-isp/","https://help.cliproxy.com/zh/static/used"]
    func create() -> WKWebView {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name:"wz")
        let v = WKWebView(frame:.zero, configuration: config)
        v.navigationDelegate = self
        #if os(iOS)
        v.scrollView.isScrollEnabled = false
        #endif
        view = v
        if let url = Bundle.main.url(forResource:"index",withExtension:"html",subdirectory:"www") {
            v.loadFileURL(url, allowingReadAccessTo:url.deletingLastPathComponent())
        }
        return v
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy)->Void) {
        let url = action.request.url
        let local = Bundle.main.url(forResource:"index",withExtension:"html",subdirectory:"www")
        decisionHandler(url?.isFileURL == true && url?.path == local?.path ? .allow : .cancel)
    }
    func open(_ url: URL) {
        guard url.scheme == "wzclash",url.absoluteString.count <= 8192 else { return }
        if ready { view?.callAsyncJavaScript("window.wzLink(link)",arguments:["link":url.absoluteString],in:nil,in:.page) { _ in } }
        else { queued = url.absoluteString }
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.isFileURL == true,
            let payload = message.body as? String, let root = try? JSONSerialization.jsonObject(with:Data(payload.utf8)) as? [String:Any],
            let id = root["id"] as? String, let action = root["action"] as? String,let args = root["args"] as? [String:Any] else { return }
        Task { @MainActor in
            var reply:[String:Any] = ["id":id]
            do { reply["data"] = try await self.handle(action,args) }
            catch { reply["error"] = action == "validate" ? "订阅校验失败，原配置已保留" : "无法完成操作，请检查网络、VPN 授权和系统状态" }
            guard let bytes = try? JSONSerialization.data(withJSONObject:reply) else { return }
            view?.callAsyncJavaScript("window.wzReply(text)",arguments:["text":String(decoding:bytes,as:UTF8.self)],in:nil,in:.page) { _ in }
        }
    }
    private func manager() async throws -> NETunnelProviderManager {
        let id = Bundle.main.bundleIdentifier! + ".Packet"
        let list = try await NETunnelProviderManager.loadAllFromPreferences()
        if let current = list.first(where:{ ($0.protocolConfiguration as? NETunnelProviderProtocol)?.providerBundleIdentifier == id }) { return current }
        let manager = NETunnelProviderManager()
        let config = NETunnelProviderProtocol()
        config.providerBundleIdentifier = id
        config.serverAddress = "WZ Clash"
        manager.protocolConfiguration = config
        manager.localizedDescription = "WZ Clash"
        return manager
    }
    private func handle(_ action:String,_ args:[String:Any]) async throws -> Any {
        let preview = args["preview"] as? Bool ?? false
        let config = args["config"] as? String ?? ""
        switch action {
        case "load": return try Shared.read("settings")
        case "save": guard let text=args["text"] as? String else {throw WZError.rejected};try Shared.save(text,"settings")
        case "ready": return await MainActor.run { self.ready=true;defer {self.queued=nil};return self.queued ?? "" }
        case "open":
            guard let link=args["url"] as? String,links.contains(link),let url=URL(string:link) else {throw WZError.rejected}
            #if os(macOS)
            return await MainActor.run { NSWorkspace.shared.open(url) }
            #else
            return await UIApplication.shared.open(url)
            #endif
        case "http":
            let json=try JSONSerialization.data(withJSONObject:args,options:.withoutEscapingSlashes)
            guard let result=WZHttp(String(decoding:json,as:UTF8.self)) else {throw WZError.unavailable}
            defer {WZFree(result)}
            return try JSONSerialization.jsonObject(with:Data(String(cString:result).utf8))
        case "validate":
            guard WZValidate(config,try Shared.stage("preview"))==0 else {throw WZError.rejected}
        case "status": return try await manager().connection.status == .connected
        case "start":
            if preview {
                guard WZStart(config,try Shared.stage("preview"),0)==0 else {throw WZError.unavailable}
                return true
            }
            let current=try await manager()
            current.isEnabled=true
            try await current.saveToPreferences()
            try await current.loadFromPreferences()
            _=try Shared.stage("live")
            try Shared.save(config,"start")
            defer { _=try? Shared.read("start",consume:true) }
            try current.connection.startVPNTunnel()
            for _ in 0..<150 {
                try await Task.sleep(nanoseconds:150_000_000)
                if current.connection.status == .connected {return true}
            }
            current.connection.stopVPNTunnel()
            throw WZError.unavailable
        case "stop","cancel":
            if preview || action=="cancel" {WZStop()}
            if !preview {
                let current=try await manager()
                current.connection.stopVPNTunnel()
                for _ in 0..<60 {
                    if [.disconnected,.invalid].contains(current.connection.status){return true}
                    try await Task.sleep(nanoseconds:150_000_000)
                }
                throw WZError.unavailable
            }
        default: throw WZError.rejected
        }
        return true
    }
}
