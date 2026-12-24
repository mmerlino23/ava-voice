//go:build !windows

package web

// sayQueueBusy: the say.ps1 queue exists only on Windows.
func sayQueueBusy() bool { return false }
