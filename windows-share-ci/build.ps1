$ErrorActionPreference = 'Stop'
function Check-Exit($what) { if ($LASTEXITCODE -ne 0) { throw "$what exited $LASTEXITCODE" } }
$ProgressPreference = 'SilentlyContinue'
Get-ChildItem .\app\test\test*.js | ForEach-Object { & node $_.FullName; Check-Exit $_.Name }

& npm ci --ignore-scripts --no-audit --no-fund
Check-Exit 'pinned build dependencies'
$nsisSetup = Join-Path $PWD 'nsis-tool.exe'
$nsisHash = '38d49f8fe09b1c332b01d0940e57b7258f4447733643273a01c59959ad9d3b0a'
$verified = $false
foreach ($mirror in @('phoenixnap', 'netix')) {
  try {
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 45 -Uri "https://$mirror.dl.sourceforge.net/project/nsis/NSIS%203/3.11/nsis-3.11-setup.exe" -OutFile $nsisSetup
    if ((Get-FileHash $nsisSetup).Hash -ieq $nsisHash) { $verified = $true; break }
    Write-Host "NSIS mirror $mirror returned different bytes; not running them."
  } catch { Write-Host "NSIS mirror $mirror did not complete." }
}
if (!$verified) { throw 'No direct mirror provided the pinned NSIS setup bytes' }
$nsisDir = Join-Path $env:RUNNER_TEMP 'nsis-share-build'
$p = Start-Process -FilePath $nsisSetup -ArgumentList "/S /D=$nsisDir" -Wait -PassThru
if ($p.ExitCode -ne 0) { throw 'NSIS setup failed' }
$nsis = Join-Path $nsisDir 'makensis.exe'
if (!(Test-Path $nsis)) { throw 'NSIS binary missing' }
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/electron/electron/releases/download/v45.5.0/electron-v45.5.0-win32-x64.zip' -OutFile electron.zip
$expected = (Get-Content .\electron-win.sha256).Trim()
if ((Get-FileHash electron.zip -Algorithm SHA256).Hash -ine $expected) { throw 'Electron zip checksum mismatch' }
Expand-Archive electron.zip .\dist\win-unpacked
Rename-Item .\dist\win-unpacked\electron.exe bplus-share.exe
Remove-Item .\dist\win-unpacked\resources\default_app.asar
& node .\embed-icon.cjs
Check-Exit 'embed icon'
& .\node_modules\.bin\asar.cmd pack app .\dist\win-unpacked\resources\app.asar
Check-Exit 'package app'
Copy-Item .\app\installer.nsi .\installer.nsi
& $nsis /WX /V3 installer.nsi
Check-Exit 'compile installer'
$hash = (Get-FileHash -LiteralPath '.\dist\B+ Offline Share Setup 1.0.34.exe').Hash
Write-Host "Source-built disposable installer SHA256: $hash"
