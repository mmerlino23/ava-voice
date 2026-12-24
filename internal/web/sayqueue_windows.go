//go:build windows

package web

import "golang.org/x/sys/windows"

// sayQueueBusy reports whether say.ps1's named lock (Global\MikeSayQueue) exists: a reply is
// waiting for the mic or playing.
func sayQueueBusy() bool {
	name, err := windows.UTF16PtrFromString(`Global\MikeSayQueue`)
	if err != nil {
		return false
	}
	h, err := windows.OpenMutex(windows.SYNCHRONIZE, false, name)
	if err != nil {
		return false
	}
	_ = windows.CloseHandle(h)
	return true
}
