//go:build windows

package proc

import (
	"errors"
	"os"
	"os/exec"
	"strconv"
	"syscall"

	"golang.org/x/sys/windows"
)

// NewGroup starts a child in its own console process group; KillGroup ends
// its whole process tree.
func NewGroup() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{CreationFlags: windows.CREATE_NEW_PROCESS_GROUP, HideWindow: true}
}

// StartDetached starts cmd with no console, in its own process group, and
// out of the caller's job object when the job allows it, so closing the
// terminal that ran `sheepdog start` does not end the daemon. It returns
// the Cmd that started (a fresh copy when the first try was refused).
func StartDetached(cmd *exec.Cmd) (*exec.Cmd, error) {
	base := uint32(windows.CREATE_NEW_PROCESS_GROUP | windows.DETACHED_PROCESS)
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: base | windows.CREATE_BREAKAWAY_FROM_JOB, HideWindow: true}
	if err := cmd.Start(); err == nil {
		return cmd, nil
	}
	// The job forbids breakaway: start inside it.
	retry := exec.Command(cmd.Path, cmd.Args[1:]...)
	retry.Dir, retry.Env, retry.Stdin, retry.Stdout, retry.Stderr = cmd.Dir, cmd.Env, cmd.Stdin, cmd.Stdout, cmd.Stderr
	retry.SysProcAttr = &syscall.SysProcAttr{CreationFlags: base, HideWindow: true}
	if err := retry.Start(); err != nil {
		return nil, err
	}
	return retry, nil
}

// KillGroup ends pid and every process it started.
func KillGroup(pid int) error {
	if pid <= 0 {
		return nil
	}
	c := exec.Command("taskkill", "/T", "/F", "/PID", strconv.Itoa(pid))
	c.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW, HideWindow: true}
	if err := c.Run(); err != nil && Alive(pid) {
		return Kill(pid)
	}
	return nil
}

// TermGroup is KillGroup: Windows has no SIGTERM for a process tree.
func TermGroup(pid int) error { return KillGroup(pid) }

// Terminate ends pid; Windows has no SIGTERM, so this is TerminateProcess.
// A process already gone is no error.
func Terminate(pid int) error {
	if err := Kill(pid); err != nil && Alive(pid) {
		return err
	}
	return nil
}

// Kill ends pid at once.
func Kill(pid int) error {
	p, err := os.FindProcess(pid)
	if err != nil {
		return err
	}
	defer func() { _ = p.Release() }()
	return p.Kill()
}

// Exists reports whether pid is running.
func Exists(pid int) bool { return Alive(pid) }

// GroupExists is Exists: Windows addresses the tree through its root.
func GroupExists(pid int) bool { return Alive(pid) }

// Alive reports whether a process with pid is running.
func Alive(pid int) bool {
	if pid <= 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return errors.Is(err, windows.ERROR_ACCESS_DENIED)
	}
	defer func() { _ = windows.CloseHandle(h) }()
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return true
	}
	return code == 259 // STILL_ACTIVE
}

// Pgrp has no Windows equivalent; this process's pid stands in for it.
func Pgrp() int { return os.Getpid() }
