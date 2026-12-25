# Plays one audio message for Mike, one at a time, never over his own talking.
# Usage: powershell -NoProfile -WindowStyle Hidden -File say.ps1 <file.mp3>
# 1. Waits its turn (a named lock: messages play one after another, never together).
# 2. Waits while any app holds the microphone (Wispr Flow dictating, a call), and 6 s after it lets go.
# 3. Opens it in Mike's media player (so he can pause or replay it), and returns when the message ends.
# Ava Voice's listener (ava-listen.exe) keeps the mic open while its Listen switch is on, so its
# hold doesn't count; instead it touches audio\ava-hearing.txt while Mike is talking to it (wait
# for that too), and audio\say-playing.txt says "playing" while a message plays so it doesn't
# type the message back.
param([Parameter(Mandatory = $true)][string]$Mp3)

$ErrorActionPreference = "Stop"
$log = Join-Path $PSScriptRoot "audio\say-log.txt"
function Log($m) { Add-Content -Path $log -Value ("{0:yyyy-MM-dd HH:mm:ss} {1}" -f (Get-Date), $m) }

$base = "HKCU:\Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone"
# Seconds since an app last let go of the mic; 0 while one has it open now.
function MicQuietFor {
  $now = [DateTime]::Now.ToFileTime(); $quiet = [double]::MaxValue
  foreach ($k in @(Get-ChildItem "$base\NonPackaged" -ErrorAction SilentlyContinue) + @(Get-ChildItem $base -ErrorAction SilentlyContinue)) {
    if ($k.PSChildName -like '*ava-listen.exe') { continue }
    $p = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
    if (-not $p.LastUsedTimeStart) { continue }
    if ($p.LastUsedTimeStop -eq 0 -or $p.LastUsedTimeStop -lt $p.LastUsedTimeStart) { return 0 }
    $quiet = [Math]::Min($quiet, ($now - $p.LastUsedTimeStop) / 1e7)
  }
  $hearing = Join-Path $PSScriptRoot "audio\ava-hearing.txt"
  if (Test-Path -LiteralPath $hearing) { $quiet = [Math]::Min($quiet, ([DateTime]::Now - (Get-Item -LiteralPath $hearing).LastWriteTime).TotalSeconds + 4) }
  return $quiet
}
$playingFlag = Join-Path $PSScriptRoot "audio\say-playing.txt"

$lock = New-Object System.Threading.Mutex($false, "Global\MikeSayQueue")
[void]$lock.WaitOne()
try {
  $waited = 0
  while ((MicQuietFor) -lt 6 -and $waited -lt 1800) { Start-Sleep -Seconds 1; $waited++ }
  if ($waited) { Log "waited ${waited}s for the mic: $Mp3" }
  Add-Type -AssemblyName PresentationCore
  $player = New-Object System.Windows.Media.MediaPlayer
  $player.Open([Uri](Resolve-Path $Mp3).Path)
  $t = 0; while (-not $player.NaturalDuration.HasTimeSpan -and $t -lt 50) { Start-Sleep -Milliseconds 100; $t++ }
  $len = if ($player.NaturalDuration.HasTimeSpan) { $player.NaturalDuration.TimeSpan.TotalSeconds } else { 60 }
  $player.Close()
  Set-Content -LiteralPath $playingFlag -Value "playing $Mp3"
  try {
    Invoke-Item (Resolve-Path $Mp3).Path
    Start-Sleep -Milliseconds ([int](($len + 1) * 1000))
  } finally { Set-Content -LiteralPath $playingFlag -Value "idle" }
  Log "played $([int]$len)s: $Mp3"
} finally { $lock.ReleaseMutex(); $lock.Dispose() }
