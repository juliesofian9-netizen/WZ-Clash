import Foundation
import CryptoKit
import Security
enum WZError: Error { case unavailable, rejected }
enum Shared {
    private static func key(create:Bool) throws -> SymmetricKey {
        var attributes:[String:Any] = [
            kSecClass as String:kSecClassGenericPassword,
            kSecAttrService as String:"app.wz.clash",
            kSecAttrAccount as String:"wz.settings.v1",
            kSecUseDataProtectionKeychain as String:true
        ]
        var query=attributes
        query[kSecReturnData as String]=true
        var value:CFTypeRef?
        let status=SecItemCopyMatching(query as CFDictionary,&value)
        if status==errSecSuccess,let bytes=value as? Data,bytes.count==32 {
            return SymmetricKey(data:bytes)
        }
        guard create && status==errSecItemNotFound else {throw NSError(domain:NSOSStatusErrorDomain,code:Int(status))}
        let newKey=SymmetricKey(size:.bits256)
        attributes[kSecAttrAccessible as String]=kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        attributes[kSecValueData as String]=newKey.withUnsafeBytes {Data($0)}
        let add=SecItemAdd(attributes as CFDictionary,nil)
        guard add==errSecSuccess else {throw NSError(domain:NSOSStatusErrorDomain,code:Int(add))}
        return newKey
    }
    static var group: URL {
        get throws {
            #if WZ_LITE
            return try FileManager.default.url(for:.applicationSupportDirectory,in:.userDomainMask,appropriateFor:nil,create:true)
            #else
            guard let name = Bundle.main.object(forInfoDictionaryKey: "WZGroup") as? String,
                  let root = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: name) else { throw WZError.unavailable }
            return root
            #endif
        }
    }
    static func folder(_ name: String) throws -> URL {
        let url = try group.appendingPathComponent(name, isDirectory: true)
        #if os(iOS)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        #else
        try FileManager.default.createDirectory(at:url, withIntermediateDirectories:true, attributes:[.posixPermissions:0o700])
        #endif
        var mutable = url, attr = URLResourceValues()
        attr.isExcludedFromBackup = true
        try mutable.setResourceValues(attr)
        return url
    }
    static func stage(_ name: String) throws -> String {
        let to = try folder(name)
        guard let geo = Bundle.main.resourceURL?.appendingPathComponent("Geo") else { throw WZError.unavailable }
        for file in ["geoip.dat", "geosite.dat", "ASN.mmdb", "Country.mmdb"] {
            let dest = to.appendingPathComponent(file)
            if !FileManager.default.fileExists(atPath: dest.path) {
                try FileManager.default.copyItem(at: geo.appendingPathComponent(file), to: dest)
            }
        }
        return to.path
    }
    static func save(_ text: String, _ file: String) throws {
        let dest = try folder("private").appendingPathComponent(file)
        let secret=try key(create:!FileManager.default.fileExists(atPath:dest.path))
        guard let bytes=try AES.GCM.seal(Data(text.utf8),using:secret,authenticating:Data(file.utf8)).combined else {throw WZError.unavailable}
        #if os(iOS)
        try bytes.write(to: dest, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try bytes.write(to: dest, options: .atomic)
        #endif
    }
    static func read(_ file: String, consume: Bool = false) throws -> String {
        let src = try folder("private").appendingPathComponent(file)
        if !FileManager.default.fileExists(atPath: src.path) { return "" }
        defer { if consume { try? FileManager.default.removeItem(at: src) } }
        let sealed=try AES.GCM.SealedBox(combined:Data(contentsOf:src))
        let value=try AES.GCM.open(sealed,using:key(create:false),authenticating:Data(file.utf8))
        return String(decoding:value,as:UTF8.self)
    }
}
