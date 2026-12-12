$ErrorActionPreference = 'Stop'
$f = $env:BPLUS_SETUP_LINK
if ([string]::IsNullOrWhiteSpace($f)) { exit 2 }
$t = (New-Object -ComObject WScript.Shell).CreateShortcut($f).TargetPath
$root = [Environment]::GetFolderPath('LocalApplicationData')
if ([string]::IsNullOrWhiteSpace($root) -or [string]::IsNullOrWhiteSpace($t)) { exit 2 }
$known = @(
  (Join-Path $root 'Programs\Bplus Software\B+ Offline Share\bplus-share.exe'),
  (Join-Path $root 'Programs\B+ Offline Share\bplus-share.exe'),
  (Join-Path $root 'Programs\bplus-share\bplus-share.exe')
)
if ($known -icontains $t) { Remove-Item -LiteralPath $f -ErrorAction Stop }
