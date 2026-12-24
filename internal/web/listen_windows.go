//go:build windows

package web

import (
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"

	"golang.org/x/sys/windows"
)

const recognizerSupported = true

// recognizerScript is Windows' own offline dictation (System.Speech), free
// and on this computer. It prints "ready", then "heard <text>" for each
// sentence, and ends when the daemon (its first argument) is gone.
const recognizerScript = `param([int]$Daemon)
$ErrorActionPreference = "Stop"
try {
  Add-Type -AssemblyName System.Speech
  $e = New-Object System.Speech.Recognition.SpeechRecognitionEngine
  $e.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
  $e.SetInputToDefaultAudioDevice()
} catch {
  [Console]::Out.WriteLine("error The speech recognizer could not start: " + $_.Exception.Message); [Console]::Out.Flush(); exit 1
}
[Console]::Out.WriteLine("ready"); [Console]::Out.Flush()
while (Get-Process -Id $Daemon -ErrorAction SilentlyContinue) {
  try { $r = $e.Recognize([TimeSpan]::FromSeconds(5)) } catch { $r = $null; Start-Sleep -Milliseconds 500 }
  if ($r -and $r.Confidence -ge 0.4 -and $r.Text.Trim()) { [Console]::Out.WriteLine("heard " + $r.Text.Trim()); [Console]::Out.Flush() }
}
`

// startRecognizer starts the recognizer with no window and returns its pid
// and its output.
func startRecognizer(ctx context.Context, dataDir string) (int, io.ReadCloser, error) {
	script := filepath.Join(dataDir, "ava-listen.ps1")
	if err := os.WriteFile(script, []byte(recognizerScript), 0o600); err != nil {
		return 0, nil, err
	}
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", script, strconv.Itoa(os.Getpid()))
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: windows.CREATE_NO_WINDOW | windows.CREATE_NEW_PROCESS_GROUP, HideWindow: true}
	out, w, err := os.Pipe()
	if err != nil {
		return 0, nil, err
	}
	cmd.Stdout = w
	if err := cmd.Start(); err != nil {
		_ = out.Close()
		_ = w.Close()
		return 0, nil, err
	}
	go func() { _ = cmd.Wait(); _ = w.Close() }()
	return cmd.Process.Pid, out, nil
}
