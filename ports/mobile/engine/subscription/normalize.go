package subscription
import (
    "bytes"
    "encoding/json"
    "github.com/metacubex/mihomo/common/convert"
)
// Only normalize all-URI lists returned by subscription URLs. Leave native YAML
// intact to retain policy groups, metadata, rules, providers and DNS.
func Normalize(b []byte) []byte {
    text:=bytes.TrimSpace(b)
    if len(text)==0||text[0]=='{'||text[0]=='<'{return b}
    decoded:=convert.DecodeBase64(text)
    for _,line:=range bytes.Split(decoded,[]byte("\n")){
        line=bytes.TrimSpace(line)
        if len(line)==0||line[0]=='#'{continue}
        scheme,_,ok:=bytes.Cut(line,[]byte("://"))
        if !ok||len(scheme)>16||bytes.ContainsAny(scheme," :\t"){return b}
    }
    nodes,err:=convert.ConvertsV2Ray(text)
    if err!=nil||len(nodes)==0{return b}
    result,err:=json.Marshal(map[string]any{"proxies":nodes})
    if err!=nil||len(result)>12<<20{return b}
    return result
}
