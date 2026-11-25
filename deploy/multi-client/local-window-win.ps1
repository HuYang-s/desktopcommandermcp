param([ValidateSet('list','activate')][string]$Operation='list')
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DCWindowNative {
 [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
 [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
}
'@
$front=[DCWindowNative]::GetForegroundWindow()
$rows=@(Get-Process | ForEach-Object {
 try {
  $h=$_.MainWindowHandle
  if($h -ne [IntPtr]::Zero -and [DCWindowNative]::IsWindowVisible($h)){
   [pscustomobject]@{pid=$_.Id;identity=($_.StartTime.ToUniversalTime().Ticks.ToString()+'-'+$h.ToInt64().ToString());name=$_.ProcessName;frontmost=($front -eq $h)}
  }
 } catch {}
})
if($Operation -eq 'list'){ConvertTo-Json -InputObject @($rows) -Compress;exit}
$target=@($rows|Where-Object { [string]$_.pid -eq $env:DC_LOCAL_TARGET_PID -and $_.identity -eq $env:DC_LOCAL_TARGET_ID })
if($target.Count -ne 1){throw 'Window no longer matches'}
$p=Get-Process -Id $target[0].pid
$h=$p.MainWindowHandle
if(($p.StartTime.ToUniversalTime().Ticks.ToString()+'-'+$h.ToInt64().ToString()) -ne $target[0].identity -or ![DCWindowNative]::IsWindow($h)){throw 'Window changed'}
[uint32]$owner=0
[void][DCWindowNative]::GetWindowThreadProcessId($h,[ref]$owner)
if($owner -ne $p.Id){throw 'Window owner changed'}
$requested=[DCWindowNative]::SetForegroundWindow($h)
ConvertTo-Json -InputObject @{requested=$requested} -Compress