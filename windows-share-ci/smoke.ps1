$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$setup = (Resolve-Path -LiteralPath '.\dist\B+ Offline Share Setup 1.0.34.exe').Path
$base = Join-Path $PWD 'baseline.exe'
Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/Bplus-Software/Bplus-Offline-Share/releases/download/v1.0.33/B%2B.Offline.Share.Setup.1.0.33.exe' -OutFile $base
if ((Get-FileHash $base).Hash -ine '9e5187491d63475367e1754f06cc9174c0d9138c82aebfa9ed896cbe011a86d2') { throw 'Unexpected baseline bytes' }
$install = Join-Path $env:LOCALAPPDATA 'Programs\Bplus Software\B+ Offline Share'
$exe = Join-Path $install 'bplus-share.exe'
$uninstall = Join-Path $install 'Uninstall B+ Offline Share.exe'
$programs = [Environment]::GetFolderPath('Programs')
$startup = [Environment]::GetFolderPath('Startup')
$legacy = Join-Path $programs 'bplus-share'
$canon = Join-Path $programs 'Bplus Software\B+ Offline Share.lnk'
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$unreg = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare'
$shell = New-Object -ComObject WScript.Shell
function Assert($v, [string]$what) { if (!$v) { throw "FAIL: $what" }; Write-Host "PASS: $what" }
function Poll([scriptblock]$condition, [string]$what) {
  for ($n=0; $n -lt 40; $n++) { if (& $condition) { Assert $true $what; return }; Start-Sleep -Milliseconds 500 }
  throw "TIMEOUT: $what"
}
function Link([string]$file, [string]$target) {
  New-Item -ItemType Directory -Force (Split-Path $file) | Out-Null
  $lnk = $shell.CreateShortcut($file); $lnk.TargetPath = $target; $lnk.Save()
}
function Exec-Setup([string]$file) {
  $p = Start-Process -FilePath $file -ArgumentList '/S' -PassThru
  if (!$p.WaitForExit(90000)) { throw 'Installer did not exit' }
  if ($p.ExitCode -ne 0) { throw "Installer exit $($p.ExitCode)" }
}
function Stop-Share { Get-Process 'bplus-share' -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep -Milliseconds 700 }
function Confirm-Install([string]$what) {
  Assert (Test-Path -LiteralPath $exe) "$what executable exists"
  Assert ((Get-ItemProperty $unreg).DisplayVersion -eq '1.0.34') "$what registered version"
  Assert (Test-Path -LiteralPath $canon) "$what canonical Start name"
  Assert ($shell.CreateShortcut($canon).TargetPath -ieq $exe) "$what canonical target"
  Poll { [bool](Get-Process 'bplus-share' -ErrorAction SilentlyContinue) } "$what app process started"
}
# Fresh install then uninstall; Windows also invokes the shipped app.
Exec-Setup $setup
Confirm-Install 'fresh install'
Stop-Share
Exec-Setup $uninstall
# NSIS's launcher can return before its temporary child finishes uninstalling.
Poll { !(Test-Path $unreg) } 'uninstaller child finished registry cleanup'
Assert (!(Test-Path -LiteralPath $canon)) 'canonical uninstalled'
Assert (!(Test-Path $unreg)) 'uninstall registration removed'

# Seed fixtures after the actual baseline install. Ownership tests use normal
# .lnk files, not mocked PowerShell and not a production profile.
Exec-Setup $base
Poll { [bool](Get-Process 'bplus-share' -ErrorAction SilentlyContinue) } '1.0.33 process started'
Stop-Share
$owned = Join-Path $programs 'bplus-share.lnk'
$ownedInGroup = Join-Path $legacy 'bplus-share.lnk'
$foreign = Join-Path $programs 'Bplus Software\bplus-share.lnk'
$foreignInGroup = Join-Path $legacy 'Keep.lnk'
$foreignStartup = Join-Path $startup 'B+ Share.lnk'
$ownedStartup = Join-Path $startup 'bplus-share.lnk'
$wrongPath = Join-Path $env:TEMP 'foreign\bplus-share.exe'
Link $owned $exe
Link $ownedInGroup $exe
Link $foreign $wrongPath
Link $foreignInGroup (Join-Path $install 'mybplus-share.exe')
Link $foreignStartup $wrongPath
Link $ownedStartup $exe
$profile = Join-Path $env:APPDATA 'bplus-share\bplus-store.json'
Poll { Test-Path -LiteralPath $profile } 'baseline saved profile'
$store = Get-Content -Raw -LiteralPath $profile | ConvertFrom-Json
$identity = $store.id
$store | Add-Member -NotePropertyName autostart -NotePropertyValue $true -Force
[IO.File]::WriteAllText($profile, ($store | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
Exec-Setup $setup
Confirm-Install 'upgrade'
Assert (!(Test-Path -LiteralPath $owned)) 'owned flat Start shortcut removed'
Assert (!(Test-Path -LiteralPath $ownedInGroup)) 'owned legacy folder shortcut removed'
Assert (!(Test-Path -LiteralPath $ownedStartup)) 'owned Startup shortcut removed'
Assert (Test-Path -LiteralPath $foreign) 'foreign same-basename shortcut preserved'
Assert (Test-Path -LiteralPath $foreignInGroup) 'nonempty folder and similarly named executable preserved'
Assert (Test-Path -LiteralPath $foreignStartup) 'foreign Startup shortcut preserved'
Assert ((Get-Content -LiteralPath $profile -Raw | ConvertFrom-Json).id -eq $identity) 'profile identity retained on upgrade'
Poll { (Get-ItemProperty $run -Name 'B+ Offline Share' -ErrorAction SilentlyContinue).'B+ Offline Share' -eq ('"' + $exe + '" --hidden') } 'saved ON choice is registered under product name with correct command'
Stop-Share
$store = Get-Content -Raw -LiteralPath $profile | ConvertFrom-Json
$store | Add-Member -NotePropertyName autostart -NotePropertyValue $false -Force
[IO.File]::WriteAllText($profile, ($store | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
Start-Process -FilePath $exe | Out-Null
Poll { [bool](Get-Process 'bplus-share' -ErrorAction SilentlyContinue) } 'app starts after OFF choice'
Poll { !$((Get-ItemProperty $run -Name 'B+ Offline Share' -ErrorAction SilentlyContinue).'B+ Offline Share') } 'manual launch repairs prior registration when saved choice is OFF'
Assert (Test-Path -LiteralPath $foreignStartup) 'app launch preserves unrelated Startup shortcut'
Stop-Share
Exec-Setup $uninstall
# NSIS's launcher can return before its temporary child finishes uninstalling.
Poll { !(Test-Path $unreg) } 'uninstaller child finished registry cleanup'
Assert (!(Test-Path -LiteralPath $canon)) 'upgrade uninstall removes canonical shortcut'
Assert (Test-Path -LiteralPath $foreign) 'uninstall preserves unrelated Start shortcut'
Assert (Test-Path -LiteralPath $foreignStartup) 'uninstall preserves unrelated Startup shortcut'
Assert (!$((Get-ItemProperty $run -Name 'B+ Offline Share' -ErrorAction SilentlyContinue).'B+ Offline Share')) 'uninstall removes managed startup registration'
Assert ((Get-Content -LiteralPath $profile -Raw | ConvertFrom-Json).id -eq $identity) 'uninstall retains profile identity'
Write-Host 'No installer was uploaded. No interactive Start shell, live update, or deliberate Windows registry failure exercised.'
