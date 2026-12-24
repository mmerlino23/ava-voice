//go:build windows

package hc

import (
	"context"
	"net"
	"strings"

	"github.com/Microsoft/go-winio"
)

// Dial connects to herdr-core: a named pipe (\\.\pipe\herdr-core-<user>-<session>.sock,
// what hc uses on Windows) or an AF_UNIX socket path.
func Dial(ctx context.Context, socket string) (net.Conn, error) {
	if strings.HasPrefix(socket, `\\.\pipe\`) {
		return winio.DialPipeContext(ctx, socket)
	}
	return (&net.Dialer{}).DialContext(ctx, "unix", socket)
}
