//go:build !windows

package web

import (
	"context"
	"errors"
	"io"
)

const recognizerSupported = false

func startRecognizer(context.Context, string) (int, io.ReadCloser, error) {
	return 0, nil, errors.New("no built-in speech recognizer on this system")
}
