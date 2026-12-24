//go:build !windows

package daemon

import (
	"errors"
	"os"
	"syscall"
)

// tryLock takes f's lock without waiting; busy is true when another process
// holds it.
func tryLock(f *os.File, exclusive bool) (busy bool, err error) {
	how := syscall.LOCK_SH
	if exclusive {
		how = syscall.LOCK_EX
	}
	if err := syscall.Flock(int(f.Fd()), how|syscall.LOCK_NB); err != nil {
		return errors.Is(err, syscall.EWOULDBLOCK), err
	}
	return false, nil
}

func unlock(f *os.File) { _ = syscall.Flock(int(f.Fd()), syscall.LOCK_UN) }
