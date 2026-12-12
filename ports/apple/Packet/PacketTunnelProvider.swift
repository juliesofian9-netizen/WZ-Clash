import NetworkExtension
import Darwin

// Bridge only the public packetFlow interface. Darwin's TUN framing is a
// four-byte network-order address family followed by one complete IP packet.
final class PacketTunnelProvider: NEPacketTunnelProvider {
    private let io = DispatchQueue(label:"app.wz.clash.packet")
    private var socketFD:Int32 = -1
    private var reader: DispatchSourceRead?
    override func startTunnel(options: [String:NSObject]?,completionHandler: @escaping (Error?)->Void) {
        let settings=NEPacketTunnelNetworkSettings(tunnelRemoteAddress:"127.0.0.1")
        let ip=NEIPv4Settings(addresses:["172.19.0.1"],subnetMasks:["255.255.255.252"])
        ip.includedRoutes=[NEIPv4Route.default()]
        settings.ipv4Settings=ip
        let v6=NEIPv6Settings(addresses:["fdfe:dcba:9876::1"],networkPrefixLengths:[126])
        v6.includedRoutes=[NEIPv6Route.default()]
        settings.ipv6Settings=v6
        settings.mtu=1400
        let dns=NEDNSSettings(servers:["172.19.0.2"])
        dns.matchDomains=[""]
        settings.dnsSettings=dns
        setTunnelNetworkSettings(settings){error in
            if let error=error { completionHandler(error);return }
            self.io.async {
                do {
                    let json=try Shared.read("start",consume:true)
                    let home=try Shared.folder("live").path
                    var pair=[Int32](repeating:-1,count:2)
                    guard !json.isEmpty,socketpair(AF_UNIX,SOCK_DGRAM,0,&pair)==0 else {throw WZError.unavailable}
                    guard WZStart(json,home,pair[1])==0 else {close(pair[0]);throw WZError.rejected}
                    let fd=pair[0]
                    self.socketFD=fd
                    _=fcntl(fd,F_SETFL,O_NONBLOCK)
                    let source=DispatchSource.makeReadSource(fileDescriptor:fd,queue:self.io)
                    source.setEventHandler{[weak self] in self?.receive(fd)}
                    source.setCancelHandler{close(fd)}
                    self.reader=source;source.resume()
                    self.sendPackets(fd)
                    completionHandler(nil)
                }catch{completionHandler(error)}
            }
        }
    }
    private func receive(_ fd:Int32){
        guard fd==socketFD else{return}
        var bytes=[UInt8](repeating:0,count:65540)
        for _ in 0..<64 {
            let n=recv(fd,&bytes,bytes.count,0)
            if n<=4{return}
            let family=Int32(bytes[3])
            if family==AF_INET || family==AF_INET6 {
                _=packetFlow.writePackets([Data(bytes[4..<n])],withProtocols:[NSNumber(value:family)])
            }
        }
    }
    private func sendPackets(_ fd:Int32) {
        packetFlow.readPackets{[weak self] packets,protocols in
            guard let self=self else{return}
            self.io.async {
                guard fd==self.socketFD else{return}
                for (packet,family) in zip(packets,protocols){
                    var frame=Data([0,0,0,family.uint8Value])
                    frame.append(packet)
                    _=frame.withUnsafeBytes{raw in Darwin.send(fd,raw.baseAddress,raw.count,0)}
                }
                self.sendPackets(fd)
            }
        }
    }
    override func stopTunnel(with reason: NEProviderStopReason,completionHandler: @escaping ()->Void) {
        io.async {
            self.socketFD = -1
            self.reader?.cancel(); self.reader=nil
            WZStop()
            completionHandler()
        }
    }
}
