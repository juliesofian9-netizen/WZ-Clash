package engine

import "testing"

func TestVault(t *testing.T) {
	key := "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
	a, err := Crypt(key, "测试订阅", true)
	b, _ := Crypt(key, "测试订阅", true)
	if a == b || err != nil {
		t.Fatal("nonce reuse or encryption error")
	}
	if text, e := Crypt(key, a, false); e != nil || text != "测试订阅" {
		t.Fatal("key mismatch")
	}
	if _, e := Crypt(key, "xx"+a[2:], false); e == nil {
		t.Fatal("tamper not detected")
	}
}
