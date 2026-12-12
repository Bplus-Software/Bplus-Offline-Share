$ErrorActionPreference = 'Stop'
function Check-Exit($what) { if ($LASTEXITCODE -ne 0) { throw "$what exited $LASTEXITCODE" } }
$ProgressPreference = 'SilentlyContinue'
Get-ChildItem .\app\test\test*.js | ForEach-Object { & node $_.FullName; Check-Exit $_.Name }

& npm ci --ignore-scripts --no-audit --no-fund
Check-Exit 'pinned build dependencies'
$nsisBundle = Join-Path $PWD 'nsis-build-tools.7z'
Invoke-WebRequest -UseBasicParsing -TimeoutSec 90 -Uri 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z' -OutFile $nsisBundle
if ((Get-FileHash $nsisBundle).Hash -ine '9877df902530f96357d13a7a31ae2b9df67f48b11ffc9a1700a7c961574ec5fa') { throw 'NSIS bundle checksum mismatch' }
$nsisDir = Join-Path $env:RUNNER_TEMP 'nsis-share-build'
$sevenZip = (Get-Command 7z.exe -ErrorAction SilentlyContinue).Source
if (!$sevenZip) { $sevenZip = Join-Path $env:ProgramFiles '7-Zip\7z.exe' }
& $sevenZip x $nsisBundle "-o$nsisDir" -y | Out-Null
Check-Exit 'extract NSIS bundle'
$env:NSISDIR = $nsisDir
$nsis = Join-Path $nsisDir 'Bin\makensis.exe'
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
