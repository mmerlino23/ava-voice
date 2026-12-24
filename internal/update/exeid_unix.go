//go:build !windows

package update

import (
	"os"
	"syscall"
)

// fileID is the device and inode of st (0, 0 when unknown).
func fileID(st os.FileInfo) (dev, ino uint64) {
	if sys, ok := st.Sys().(*syscall.Stat_t); ok {
		return uint64(sys.Dev), uint64(sys.Ino) //nolint:unconvert // Dev is int32 on darwin
	}
	return 0, 0
}
