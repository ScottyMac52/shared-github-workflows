#Requires -Version 7.0
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_OS -ne 'Windows' -or $env:RUNNER_ENVIRONMENT -ne 'self-hosted') {
    throw 'This guard requires a self-hosted Windows runner.'
}
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
    throw 'Interactive Windows smoke requires a logged-on desktop runner, not a Windows service/session 0.'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class RunnerDesktopCheck {
    [DllImport("user32.dll", SetLastError=true)]
    public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError=true)]
    public static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder info, uint length, out uint needed);
    [DllImport("wtsapi32.dll", SetLastError=true)]
    public static extern bool WTSQuerySessionInformation(IntPtr server, int session, int filter, out IntPtr buffer, out int bytes);
    [DllImport("wtsapi32.dll")]
    public static extern void WTSFreeMemory(IntPtr buffer);
}
'@
$session = (Get-Process -Id $PID).SessionId
$buffer = [IntPtr]::Zero
$bytes = 0
if (-not [RunnerDesktopCheck]::WTSQuerySessionInformation([IntPtr]::Zero, $session, 8, [ref]$buffer, [ref]$bytes)) {
    throw 'Cannot verify Windows session state.'
}
try {
    if ($bytes -lt 4 -or [Runtime.InteropServices.Marshal]::ReadInt32($buffer) -ne 0) {
        throw 'Windows desktop session is not active. Keep the dedicated runner console logged on and unlocked.'
    }
} finally {
    [RunnerDesktopCheck]::WTSFreeMemory($buffer)
}
$desktop = [RunnerDesktopCheck]::OpenInputDesktop(0, $false, 1)
if ($desktop -eq [IntPtr]::Zero) {
    throw 'No accessible input desktop; unlock the dedicated runner desktop.'
}
try {
    $name = [Text.StringBuilder]::new(256)
    [uint32]$needed = 0
    if (-not [RunnerDesktopCheck]::GetUserObjectInformation($desktop, 2, $name, 512, [ref]$needed) -or $name.ToString() -ne 'Default') {
        throw 'The input desktop is not the unlocked Default desktop.'
    }
} finally {
    [void][RunnerDesktopCheck]::CloseDesktop($desktop)
}
Write-Host "Verified active unlocked interactive Windows session $session."
