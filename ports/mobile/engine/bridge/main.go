package main

/*
#include <stdlib.h>
*/
import "C"
import (
	"app.wz.clash/engine"
	"unsafe"
)

//export WZStart
func WZStart(config, home *C.char, fd C.int) C.int {
	if err := engine.Start(C.GoString(config), C.GoString(home), int(fd)); err != nil {
		return -1
	}
	return 0
}

//export WZValidate
func WZValidate(config, home *C.char) C.int {
	if err := engine.Validate(C.GoString(config), C.GoString(home)); err != nil {
		return -1
	}
	return 0
}

//export WZStop
func WZStop() { engine.Stop() }

//export WZActive
func WZActive() C.int {
	if engine.Active() {
		return 1
	}
	return 0
}

//export WZHttp
func WZHttp(args *C.char) *C.char {
	result, err := engine.HTTP(C.GoString(args))
	if err != nil {
		return nil
	}
	return C.CString(result)
}

//export WZCrypt
func WZCrypt(key, text *C.char, seal C.int) *C.char {
	result, err := engine.Crypt(C.GoString(key), C.GoString(text), seal != 0)
	if err != nil {
		return nil
	}
	return C.CString(result)
}

//export WZFree
func WZFree(ptr *C.char) { C.free(unsafe.Pointer(ptr)) }
func main()              {}
