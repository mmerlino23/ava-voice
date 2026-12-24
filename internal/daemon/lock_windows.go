//go:build windows

package daemon

import (
	"errors"
	"os"

	"golang.org/x/sys/windows"
)

// lockRange returns the byte range the lock covers: one byte far past the
// end of the pid file, because a Windows lock also blocks reads of the bytes
// it covers and the CLI reads the pid file while the daemon holds the lock.
func lockRange() *windows.Overlapped { return &windows.Overlapped{OffsetHigh: 0x7fffffff} }

// tryLock takes f's lock without waiting; busy is true when another process
// holds it.
func tryLock(f *os.File, exclusive bool) (busy bool, err error) {
	flags := uint32(windows.LOCKFILE_FAIL_IMMEDIATELY)
	if exclusive {
		flags |= windows.LOCKFILE_EXCLUSIVE_LOCK
	}
	if err := windows.LockFileEx(windows.Handle(f.Fd()), flags, 0, 1, 0, lockRange()); err != nil {
		return errors.Is(err, windows.ERROR_LOCK_VIOLATION), err
	}
	return false, nil
}

func unlock(f *os.File) { _ = windows.UnlockFileEx(windows.Handle(f.Fd()), 0, 1, 0, lockRange()) }
