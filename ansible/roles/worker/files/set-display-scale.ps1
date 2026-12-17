# A11-643: pin the capture account's display scaling, then read back the DPI a program on this desktop is given.
#
# Run by tasks/display.yml in the worker's own interactive session: the values are per user, and the DPI belongs to the desktop.
#   exit 0    the DPI read back is the pinned one
#   exit 75   it is not. Windows applies a new scale at a logon, so the caller restarts the box and runs this again
#   any other exit is a failure, and the transcript says why
param(
  [Parameter(Mandatory = $true)][ValidateRange(100, 500)][int]$Percent
)
$ErrorActionPreference = 'Stop'
$dpiAtFullScale = 96
$restartNeeded = 75
$pinned = [int]($dpiAtFullScale * $Percent / 100)

$desktop = 'HKCU:\Control Panel\Desktop'
Set-ItemProperty -Path $desktop -Name LogPixels -Value $pinned -Type DWord
# 1 applies LogPixels to every display, in place of the scale Windows picks for each.
Set-ItemProperty -Path $desktop -Name Win8DpiScaling -Value 1 -Type DWord
# A per-monitor override beats both values above.
$perMonitor = "$desktop\PerMonitorSettings"
if (Test-Path $perMonitor) {
  Get-ChildItem $perMonitor | ForEach-Object { Remove-ItemProperty -Path $_.PSPath -Name DpiValue -ErrorAction SilentlyContinue }
}

Add-Type -Namespace A11y -Name Dpi -MemberDefinition @'
[DllImport("shcore.dll")] public static extern int SetProcessDpiAwareness(int awareness);
[DllImport("shcore.dll")] public static extern int GetProcessDpiAwareness(IntPtr process, out int awareness);
[DllImport("user32.dll")] public static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
[DllImport("shcore.dll")] public static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint x, out uint y);
'@

# A process that has not declared itself DPI-aware is told 96 whatever the screen is scaled to, so the read below would pass on any box.
$perMonitorAware = 2
[void][A11y.Dpi]::SetProcessDpiAwareness($perMonitorAware)
$awareness = 0
[void][A11y.Dpi]::GetProcessDpiAwareness([IntPtr]::Zero, [ref]$awareness)
if ($awareness -eq 0) { throw 'this process is not DPI-aware, so the DPI it would be told is not the screen''s' }

$defaultToPrimary = 1
$effectiveDpiType = 0
$dpiX = [uint32]0
$dpiY = [uint32]0
$monitor = [A11y.Dpi]::MonitorFromWindow([IntPtr]::Zero, $defaultToPrimary)
$result = [A11y.Dpi]::GetDpiForMonitor($monitor, $effectiveDpiType, [ref]$dpiX, [ref]$dpiY)
if ($result -ne 0) { throw "GetDpiForMonitor returned $result" }

Write-Host "display scaling: the screen reads $dpiX DPI, pinned $pinned ($Percent percent)"
if ($dpiX -eq $pinned) { exit 0 }
exit $restartNeeded
