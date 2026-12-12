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
	l.Close()
	cfg := fmt.Sprintf("{\"external-controller\":%q,\"secret\":%q,\"allow-lan\":false,\"tun\":{\"enable\":false},\"rules\":[\"MATCH,REJECT\"]}", addr, strings.Repeat("a", 64))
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
	for i := 0; i < 50; i++ {
		r, e := HTTP(fmt.Sprintf("{\"url\":\"http://%s/version\",\"headers\":{\"Authorization\":\"Bearer %s\"},\"limit\":2048}", addr, strings.Repeat("a", 64)))
		if e == nil && strings.Contains(r, "version") {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("no controller")
}
