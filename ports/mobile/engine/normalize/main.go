package main

import (
	"app.wz.clash/engine/subscription"
	"io"
	"os"
)

func main() {
	data, err := io.ReadAll(io.LimitReader(os.Stdin, (12<<20)+1))
	if err != nil || len(data) > 12<<20 {
		os.Exit(1)
	}
	_, err = os.Stdout.Write(subscription.Normalize(data))
	if err != nil {
		os.Exit(2)
	}
}
