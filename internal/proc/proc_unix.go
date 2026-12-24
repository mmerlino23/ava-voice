//go:build !windows

package proc

import (
	"errors"
	"os/exec"
	"syscall"
)

// NewGroup makes a child its own process group leader, so KillGroup reaches
// every grandchild.
func NewGroup() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setpgid: true} }

// StartDetached starts cmd in a new session, cut off from this terminal,
// and returns it.
func StartDetached(cmd *exec.Cmd) (*exec.Cmd, error) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	return cmd, cmd.Start()
}

// KillGroup sends SIGKILL to the process group pid leads.
func KillGroup(pid int) error { return syscall.Kill(-pid, syscall.SIGKILL) }

// TermGroup sends SIGTERM to the process group pid leads.
func TermGroup(pid int) error { return syscall.Kill(-pid, syscall.SIGTERM) }

// Terminate asks pid to exit (SIGTERM); a process already gone is no error.
func Terminate(pid int) error {
	if err := syscall.Kill(pid, syscall.SIGTERM); err != nil && !errors.Is(err, syscall.ESRCH) {
		return err
	}
	return nil
}

// Kill ends pid at once (SIGKILL).
func Kill(pid int) error { return syscall.Kill(pid, syscall.SIGKILL) }

// Exists reports whether pid can be signalled.
func Exists(pid int) bool { return syscall.Kill(pid, 0) == nil }

// GroupExists reports whether the process group pid leads can be signalled.
func GroupExists(pid int) bool { return syscall.Kill(-pid, 0) == nil }

// Alive reports whether a process with pid exists, owned by anyone.
func Alive(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || errors.Is(err, syscall.EPERM)
}

// Pgrp is this process's group id.
func Pgrp() int { return syscall.Getpgrp() }
