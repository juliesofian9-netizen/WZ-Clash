package engine

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"io"
)

func Crypt(key64, text string, seal bool) (string, error) {
	key, err := base64.StdEncoding.DecodeString(key64)
	if err != nil || len(key) != 32 {
		return "", errors.New("asset unavailable")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", err
	}
	g, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	n := g.NonceSize()
	if seal {
		nonce := make([]byte, n)
		if _, err = io.ReadFull(rand.Reader, nonce); err != nil {
			return "", err
		}
		return base64.StdEncoding.EncodeToString(g.Seal(nonce, nonce, []byte(text), nil)), nil
	}
	data, err := base64.StdEncoding.DecodeString(text)
	if err != nil || len(data) < n+g.Overhead() {
		return "", errors.New("vault corrupted")
	}
	plain, err := g.Open(nil, data[:n], data[n:], nil)
	if err != nil {
		return "", err
	}
	return string(plain), nil
}
