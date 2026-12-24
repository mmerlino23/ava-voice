//go:build !windows

package web

import (
	"os"
	"syscall"
)

// folderOpenFlags: O_DIRECTORY makes a FIFO or file fail at once instead of
// blocking.
const folderOpenFlags = os.O_RDONLY | syscall.O_DIRECTORY | syscall.O_NONBLOCK
