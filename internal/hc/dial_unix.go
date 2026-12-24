//go:build !windows

package hc

import (
	"context"
	"net"
)

// Dial connects to herdr-core's socket.
func Dial(ctx context.Context, socket string) (net.Conn, error) {
	return (&net.Dialer{}).DialContext(ctx, "unix", socket)
}
