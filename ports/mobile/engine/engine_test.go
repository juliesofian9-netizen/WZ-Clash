package engine

import (
	"fmt"
	"github.com/metacubex/mihomo/component/profile/cachefile"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestHTTP(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "fixture") }))
	defer srv.Close()
	a, err := HTTP(fmt.Sprintf("{\"url\":%q,\"limit\":32}", srv.URL))
	if err != nil || !strings.Contains(a, "fixture") {
		t.Fatal(err)
	}
	if _, err = HTTP(fmt.Sprintf("{\"url\":%q,\"limit\":2}", srv.URL)); err == nil {
		t.Fatal("limit")
	}
}
func TestPreview(t *testing.T) {
	dir := t.TempDir()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	proxy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	mixed := proxy.Addr().(*net.TCPAddr).Port
	proxy.Close()
	l.Close()
	cfg := fmt.Sprintf("{\"external-controller\":%q,\"secret\":%q,\"mixed-port\":%d,\"allow-lan\":false,\"tun\":{\"enable\":false},\"rules\":[\"MATCH,DIRECT\"]}", addr, strings.Repeat("a", 64), mixed)
	if Validate(cfg, dir) != nil {
		t.Fatal("parse")
	}
	if err := Start(cfg, dir, 0); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if c := cachefile.Cache(); c.DB != nil {
			_ = c.Close()
		}
	}()
	defer Stop()
	online := false
	for i := 0; i < 50; i++ {
		r, e := HTTP(fmt.Sprintf("{\"url\":\"http://%s/version\",\"headers\":{\"Authorization\":\"Bearer %s\"},\"limit\":2048}", addr, strings.Repeat("a", 64)))
		if e == nil && strings.Contains(r, "version") {
			online = true
			break
		}
		time.Sleep(50 * time.Millisecond)
	}
	if !online {
		t.Fatal("no controller")
	}
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, "WZ-PORT-OK") }))
	defer origin.Close()
	for i := 0; i < 2; i++ {
		if i != 0 {
			if err := Start(cfg, dir, 0); err != nil {
				t.Fatal(err)
			}
		}
		resp, err := HTTP(fmt.Sprintf(`{"url":%q,"proxy":%d,"limit":1024}`, origin.URL, mixed))
		if err != nil || !strings.Contains(resp, "WZ-PORT-OK") {
			t.Fatal("mixed port has not forwarded request", err)
		}
		Stop()
		if Active() {
			t.Fatal("core still active")
		}
		addr := fmt.Sprintf("127.0.0.1:%d", mixed)
		tcp, err := net.Listen("tcp", addr)
		if err != nil {
			t.Fatal("TCP not released", err)
		}
		tcp.Close()
		udp, err := net.ListenPacket("udp", addr)
		if err != nil {
			t.Fatal("UDP not released", err)
		}
		udp.Close()
	}
}
