package subscription
import("testing";"encoding/base64";"strings")
func TestList(t *testing.T){
 s:="trojan://test@127.0.0.1:1234#node"
 for _,body:=range []string{s,base64.StdEncoding.EncodeToString([]byte(s))}{
  if !strings.Contains(string(Normalize([]byte(body))),"proxies"){t.Fatal("URI list not recognized")}
 }
 y:="proxies:\n  - {name: local, type: http, server: localhost, port: 9000}\nrules: [MATCH,local]"
 if string(Normalize([]byte(y)))!=y{t.Fatal("unexpected YAML rewrite")}
}
