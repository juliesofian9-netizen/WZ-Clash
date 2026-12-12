#!/bin/bash
# Only run inside an isolated ephemeral network namespace on a CI runner.
set -eu
test "${GITHUB_ACTIONS:-}" = true
test "$(readlink /proc/self/ns/net)" != "$(readlink /proc/1/ns/net)"
test -c /dev/net/tun
ip link set lo up
config=$(mktemp)
cat > "$config" <<'EOF'
mode: direct
allow-lan: false
tun:
  enable: true
  device: wzlab
  stack: gvisor
  auto-route: false
  auto-detect-interface: false
  dns-hijack: [any:53]
  mtu: 1400
dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver: [127.0.0.1:5353]
rules: ["MATCH,DIRECT"]
EOF
resources/mihomo -d "$PWD/resources" -f "$config" &
core=$!
trap 'kill "$core" 2>/dev/null || true' EXIT
for n in {1..30}; do
  if ip link show wzlab >/dev/null 2>&1; then break; fi
  sleep .2
done
ip link show wzlab
ip route add 203.0.113.77/32 dev wzlab
# Send a DNS question to an address only reachable via WZ's isolated TUN.
python3 - <<'PY'
import socket,struct
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.settimeout(4)
q=struct.pack('!HHHHHH',0x3141,0x0100,1,0,0,0)+b'\x02wz\x04test\x00\x00\x01\x00\x01'
s.sendto(q,('203.0.113.77',53))
answer,src=s.recvfrom(512)
assert src==('203.0.113.77',53) and answer[:2]==q[:2] and answer[7]>0 and answer[-4:-2]==bytes([198,18]),(answer,src)
print('TUN DNS response verified')
PY
kill -TERM "$core"; wait "$core"
if ip link show wzlab 2>/dev/null; then exit 1; fi
echo "TUN closed"
