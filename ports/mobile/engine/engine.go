// Shared embedded core for the application and its OS-managed VPN extension.
// Each process owns at most one instance. The application uses only a preview.
package engine

import (
	"app.wz.clash/engine/subscription"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/metacubex/mihomo/config"
	C "github.com/metacubex/mihomo/constant"
	"github.com/metacubex/mihomo/hub"
	"github.com/metacubex/mihomo/hub/executor"
	"github.com/metacubex/mihomo/hub/route"
	"github.com/metacubex/mihomo/listener"
	"github.com/metacubex/mihomo/tunnel"
	"io"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"
)

var mu sync.Mutex
var running bool

func parse(text, home string, fd int) (*config.Config, error) {
	if len(text) > 64<<20 || home == "" {
		return nil, errors.New("invalid configuration")
	}
	if err := os.MkdirAll(home, 0700); err != nil {
		return nil, err
	}
	C.SetHomeDir(home)
	var fields map[string]any
	if err := json.Unmarshal([]byte(text), &fields); err != nil {
		return nil, err
	}
	tun, ok := fields["tun"].(map[string]any)
	if !ok || fields["allow-lan"] != false || !strings.HasPrefix(fmt.Sprint(fields["external-controller"]), "127.0.0.1:") || len(fmt.Sprint(fields["secret"])) != 64 {
		return nil, errors.New("invalid network settings")
	}
	tun["enable"] = fd > 0
	tun["file-descriptor"] = fd
	data, err := json.Marshal(fields)
	if err != nil {
		return nil, err
	}
	return executor.ParseWithBytes(data)
}
func Validate(text, home string) error {
	mu.Lock()
	defer mu.Unlock()
	_, err := parse(text, home, 0)
	return err
}
func Start(text, home string, fd int) error {
	mu.Lock()
	defer mu.Unlock()
	if running {
		return errors.New("already running")
	}
	cfg, err := parse(text, home, fd)
	if err != nil {
		return err
	}
	route.SetEmbedMode(true)
	hub.ApplyConfig(cfg)
	running = true
	if fd > 0 && !executor.GetGeneral().Tun.Enable {
		shutdown()
		return errors.New("VPN interface unavailable")
	}
	return nil
}
func shutdown() {
	if !running {
		return
	}
	// Shutdown closes TUN only. A preview must also give up both mixed
	// listeners before the production process can claim the selected port.
	listener.ReCreateMixed(0, tunnel.Tunnel)
	executor.Shutdown()
	route.ReCreateServer(&route.Config{})
	running = false
}
func Stop()        { mu.Lock(); defer mu.Unlock(); shutdown() }
func Active() bool { mu.Lock(); defer mu.Unlock(); return running }

type Request struct {
	URL      string
	Method   string
	Body     string
	Headers  map[string]string
	Redirect bool
	Proxy    int
	Limit    int64
}

func HTTP(args string) (string, error) {
	var r Request
	if err := json.Unmarshal([]byte(args), &r); err != nil {
		return "", err
	}
	if r.Limit <= 0 || r.Limit > 12<<20 {
		return "", errors.New("invalid size")
	}
	if r.Method == "" {
		r.Method = http.MethodGet
	}
	if r.Method != "GET" && r.Method != "POST" && r.Method != "PUT" {
		return "", errors.New("invalid method")
	}
	req, err := http.NewRequest(r.Method, r.URL, bytes.NewBufferString(r.Body))
	if err != nil || req.URL.User != nil || (req.URL.Scheme != "http" && req.URL.Scheme != "https") {
		return "", errors.New("invalid URL")
	}
	for k, v := range r.Headers {
		if !strings.EqualFold(k, "content-length") {
			req.Header.Set(k, v)
		}
	}
	transport := &http.Transport{DisableKeepAlives: true}
	if r.Proxy > 0 && r.Proxy < 65536 {
		transport.Proxy = http.ProxyURL(&url.URL{Scheme: "http", Host: fmt.Sprintf("127.0.0.1:%d", r.Proxy)})
	}
	client := http.Client{Transport: transport, Timeout: 18 * time.Second, CheckRedirect: func(next *http.Request, via []*http.Request) error {
		if !r.Redirect || len(via) > 4 || next.URL.User != nil || via[0].URL.Scheme == "https" && next.URL.Scheme != "https" {
			return http.ErrUseLastResponse
		}
		return nil
	}}
	response, err := client.Do(req)
	if err != nil {
		return "", errors.New("request failed")
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, r.Limit+1))
	if err != nil || int64(len(data)) > r.Limit {
		return "", errors.New("response too large")
	}
	if r.Redirect && response.StatusCode >= 200 && response.StatusCode < 300 {
		data = subscription.Normalize(data)
	}
	headers := map[string]string{}
	for _, name := range []string{"subscription-userinfo", "content-disposition", "profile-update-interval"} {
		headers[name] = response.Header.Get(name)
	}
	result, err := json.Marshal(map[string]any{"status": response.StatusCode, "text": string(data), "headers": headers})
	return string(result), err
}
