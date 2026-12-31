; B+ Offline Share - Windows installer (NSIS, per-user, no admin)
Unicode true
!include "LogicLib.nsh"
!define APPNAME "B+ Offline Share"
!define VERSION "1.0.51"
!define APPDIR "$LOCALAPPDATA\Programs\Bplus Software\B+ Offline Share"
!define OLDDIR "$LOCALAPPDATA\Programs\B+ Offline Share"

Name "${APPNAME}"
Icon "build\icon.ico"
UninstallIcon "build\icon.ico"
OutFile "dist\B+ Offline Share Setup ${VERSION}.exe"
InstallDir "${APPDIR}"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show
; (lzma experiment deferred: slower sandbox builds; default compression kept)


; A path is passed as data, never interpolated into PowerShell source.
; A missing, unreadable or unrelated shortcut is preserved. Check and remove
; in the same process; the directory itself is only removed when empty.
!macro DeleteShortcutIfOurs LINK
  ${If} ${FileExists} "${LINK}"
    System::Call 'kernel32::SetEnvironmentVariableW(w "BPLUS_SETUP_LINK", w "${LINK}") i.r0'
    ${If} $0 != 0
      ; Encoded static content of shortcut-cleanup.ps1 avoids multi-shell quoting.
      nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -EncodedCommand JABFAHIAcgBvAHIAQQBjAHQAaQBvAG4AUAByAGUAZgBlAHIAZQBuAGMAZQAgAD0AIAAnAFMAdABvAHAAJwAKACQAZgAgAD0AIAAkAGUAbgB2ADoAQgBQAEwAVQBTAF8AUwBFAFQAVQBQAF8ATABJAE4ASwAKAGkAZgAgACgAWwBzAHQAcgBpAG4AZwBdADoAOgBJAHMATgB1AGwAbABPAHIAVwBoAGkAdABlAFMAcABhAGMAZQAoACQAZgApACkAIAB7ACAAZQB4AGkAdAAgADIAIAB9AAoAJAB0ACAAPQAgACgATgBlAHcALQBPAGIAagBlAGMAdAAgAC0AQwBvAG0ATwBiAGoAZQBjAHQAIABXAFMAYwByAGkAcAB0AC4AUwBoAGUAbABsACkALgBDAHIAZQBhAHQAZQBTAGgAbwByAHQAYwB1AHQAKAAkAGYAKQAuAFQAYQByAGcAZQB0AFAAYQB0AGgACgAkAHIAbwBvAHQAIAA9ACAAWwBFAG4AdgBpAHIAbwBuAG0AZQBuAHQAXQA6ADoARwBlAHQARgBvAGwAZABlAHIAUABhAHQAaAAoACcATABvAGMAYQBsAEEAcABwAGwAaQBjAGEAdABpAG8AbgBEAGEAdABhACcAKQAKAGkAZgAgACgAWwBzAHQAcgBpAG4AZwBdADoAOgBJAHMATgB1AGwAbABPAHIAVwBoAGkAdABlAFMAcABhAGMAZQAoACQAcgBvAG8AdAApACAALQBvAHIAIABbAHMAdAByAGkAbgBnAF0AOgA6AEkAcwBOAHUAbABsAE8AcgBXAGgAaQB0AGUAUwBwAGEAYwBlACgAJAB0ACkAKQAgAHsAIABlAHgAaQB0ACAAMgAgAH0ACgAkAGsAbgBvAHcAbgAgAD0AIABAACgACgAgACAAKABKAG8AaQBuAC0AUABhAHQAaAAgACQAcgBvAG8AdAAgACcAUAByAG8AZwByAGEAbQBzAFwAQgBwAGwAdQBzACAAUwBvAGYAdAB3AGEAcgBlAFwAQgArACAATwBmAGYAbABpAG4AZQAgAFMAaABhAHIAZQBcAGIAcABsAHUAcwAtAHMAaABhAHIAZQAuAGUAeABlACcAKQAsAAoAIAAgACgASgBvAGkAbgAtAFAAYQB0AGgAIAAkAHIAbwBvAHQAIAAnAFAAcgBvAGcAcgBhAG0AcwBcAEIAKwAgAE8AZgBmAGwAaQBuAGUAIABTAGgAYQByAGUAXABiAHAAbAB1AHMALQBzAGgAYQByAGUALgBlAHgAZQAnACkALAAKACAAIAAoAEoAbwBpAG4ALQBQAGEAdABoACAAJAByAG8AbwB0ACAAJwBQAHIAbwBnAHIAYQBtAHMAXABiAHAAbAB1AHMALQBzAGgAYQByAGUAXABiAHAAbAB1AHMALQBzAGgAYQByAGUALgBlAHgAZQAnACkACgApAAoAaQBmACAAKAAkAGsAbgBvAHcAbgAgAC0AaQBjAG8AbgB0AGEAaQBuAHMAIAAkAHQAKQAgAHsAIABSAGUAbQBvAHYAZQAtAEkAdABlAG0AIAAtAEwAaQB0AGUAcgBhAGwAUABhAHQAaAAgACQAZgAgAC0ARQByAHIAbwByAEEAYwB0AGkAbwBuACAAUwB0AG8AcAAgAH0ACgA='
      Pop $0
    ${EndIf}
    System::Call 'kernel32::SetEnvironmentVariableW(w "BPLUS_SETUP_LINK", p 0)'
  ${EndIf}
!macroend

!macro RemoveOwnedLegacyLinks
  !insertmacro DeleteShortcutIfOurs "$SMPROGRAMS\bplus-share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SMPROGRAMS\Bplus Software\bplus-share.lnk"
  !insertmacro DeleteShortcutIfOurs "$DESKTOP\bplus-share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SMPROGRAMS\bplus-share\bplus-share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SMPROGRAMS\B+ Offline Share\B+ Offline Share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SMSTARTUP\B+ Offline Share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SMSTARTUP\B+ Share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SMSTARTUP\bplus-share.lnk"
  RMDir "$SMPROGRAMS\bplus-share"
  RMDir "$SMPROGRAMS\B+ Offline Share"
!macroend

; 1.0.15: when an older copy is already installed, skip the directory page -
; an update becomes: setup opens, extracts, relaunches. No clicks.
Var IsUpgrade
Function .onInit
  StrCpy $IsUpgrade 0
  ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare" "UninstallString"
  StrCmp $0 "" +2
    StrCpy $IsUpgrade 1
  ; 1.0.15 review: a running copy holds its files locked and an install over it
  ; fails mid-copy. Ask Windows to close it gracefully (WM_CLOSE) and give it a
  ; moment. The in-app updater already quits the app before spawning setup, so
  ; this only matters for a manual setup run while the app is open.
  nsExec::ExecToStack 'taskkill /IM bplus-share.exe'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 +2
    Sleep 2000
  ; Dec 2026 review: the app hides to the tray on a polite close and keeps its
  ; files locked, so force the exit (data writes are atomic temp+rename).
  nsExec::ExecToStack 'taskkill /F /IM bplus-share.exe'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 +2
    Sleep 1000
FunctionEnd
Function skipDirIfUpgrade
  StrCmp $IsUpgrade 1 0 +2
    Abort
FunctionEnd

; 1.0.15 hotfix: the skip must be the PRE callback - Abort in the LEAVE slot
; refuses to leave the page, which is exactly the "Install does nothing" bug.
Page directory skipDirIfUpgrade "" ""
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Install"
  SetShellVarContext current
  ; Dec 2026 review: the uninstaller removes the install folder, so the folder
  ; must be ours. If the user picked some other folder, install INSIDE it.
  StrCpy $0 $INSTDIR 16 -16
  StrCmp $0 "B+ Offline Share" +2 0
    StrCpy $INSTDIR "$INSTDIR\B+ Offline Share"
  ; 1.0.18 (Basem): every B+ program lives under one parent folder, "Bplus
  ; Software". Remove a pre-1.0.18 install from the old root (same uninstall
  ; registry key, so one entry; userData/pairings are untouched). The desktop
  ; shortcut is recreated below pointing at the new path.
  IfFileExists "${OLDDIR}\bplus-share.exe" 0 +2
    RMDir /r "${OLDDIR}"
  ; 1.0.33 (Basem): kill boot launches the Settings toggle cannot see. Older
  ; builds/experiments left login entries under other names (or a Startup
  ; shortcut) pointing at this install dir; they survive upgrades and launch
  ; the app at boot while "Start with Windows" shows OFF. Remove every name we
  ; have ever used; the app re-adds the single managed entry at launch when
  ; autostart is enabled (it also removes any Run value pointing here).
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.bplus.share"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "B+ Offline Share"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "bplus-share"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "bplus-share.exe"
  !insertmacro RemoveOwnedLegacyLinks
  SetOutPath "$INSTDIR"
  File /r "dist\win-unpacked\*.*"
  WriteUninstaller "$INSTDIR\Uninstall B+ Offline Share.exe"
  CreateDirectory "$SMPROGRAMS\Bplus Software"
  CreateShortcut "$SMPROGRAMS\Bplus Software\B+ Offline Share.lnk" "$INSTDIR\bplus-share.exe" "" "$INSTDIR\bplus-share.exe" 0
  CreateShortcut "$DESKTOP\B+ Offline Share.lnk" "$INSTDIR\bplus-share.exe" "" "$INSTDIR\bplus-share.exe" 0
  ; 1.0.21 (Basem): Explorer right-click > Send to > B+ Share passes the
  ; selected files on the command line; the app shows its device/group picker.
  ; (1.0.22: this line was missing from the shipped 1.0.21 installer.)
  CreateShortcut "$SENDTO\B+ Share.lnk" "$INSTDIR\bplus-share.exe" "" "$INSTDIR\bplus-share.exe" 0
  ; 1.0.22: classic right-click verb as a second entry point (per-user, no
  ; admin); the app also self-heals both entries on every launch.
  WriteRegStr HKCU "Software\Classes\*\shell\BplusShare" "" "إرسال عبر B+ Share"
  WriteRegStr HKCU "Software\Classes\*\shell\BplusShare" "Icon" "$INSTDIR\bplus-share.exe"
  WriteRegStr HKCU "Software\Classes\*\shell\BplusShare\command" "" '"$INSTDIR\bplus-share.exe" "%1"'
  ; best effort: make Windows drop stale cached icons for the repaired shortcuts
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare" "Publisher" "Bplus Software"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare" "UninstallString" "$\"$INSTDIR\Uninstall B+ Offline Share.exe$\""
  ; 1.0.38 (Basem): the Programs and Features row had a generic icon because no
  ; DisplayIcon was written. Point it at the app exe, which carries the five frames.
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare" "DisplayIcon" "$\"$INSTDIR\bplus-share.exe$\",0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare" "InstallLocation" "$INSTDIR"
  ; 1.0.51 (Basem): Windows drops inbound packets to a program that has no
  ; firewall rule, so the phone cannot find this PC (mDNS, UDP 5353) and a send
  ; to it times out (TCP 47200). One program rule covers both ports on every
  ; network profile. Adding it needs elevation and this is a per-user install
  ; with none, so try it first and, if Windows refuses, ask once and let the
  ; user approve the elevated command. Silent installs never prompt.
  nsExec::ExecToStack 'netsh advfirewall firewall delete rule name="B+ Offline Share"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh advfirewall firewall add rule name="B+ Offline Share" dir=in action=allow program="$INSTDIR\bplus-share.exe" enable=yes profile=any'
  Pop $0
  Pop $1
  StrCmp $0 "0" fwDone
    IfSilent fwDone
    MessageBox MB_YESNO|MB_ICONQUESTION "علشان الموبايل يلاقي الكمبيوتر ويقدر يبعت له، ويندوز لازم يسمح للبرنامج بالاتصال الجاي. الموافقة تفتح نافذة صلاحيات ويندوز مرة واحدة وتضيف القاعدة." IDNO fwDone
    ExecShell "runas" "$SYSDIR\netsh.exe" 'advfirewall firewall add rule name="B+ Offline Share" dir=in action=allow program="$INSTDIR\bplus-share.exe" enable=yes profile=any' SW_SHOWNORMAL
  fwDone:
  ; 1.0.10 (Basem): open the app when installation finishes
  Exec '"$INSTDIR\bplus-share.exe"'
SectionEnd

Function un.onInit
  nsExec::ExecToStack 'taskkill /IM bplus-share.exe'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 +2
    Sleep 2000
  nsExec::ExecToStack 'taskkill /F /IM bplus-share.exe'
  Pop $0
  Pop $1
  StrCmp $0 "0" 0 +2
    Sleep 1000
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  ; 1.0.51: the firewall rule points at the exe this uninstaller is deleting.
  ; Removing it needs elevation; if Windows refuses it stays behind pointing at
  ; a path that no longer exists, which grants nothing.
  nsExec::ExecToStack 'netsh advfirewall firewall delete rule name="B+ Offline Share"'
  Pop $0
  Pop $1
  ; Dec 2026 review: remove the whole folder only when it is clearly ours;
  ; otherwise delete just the files we installed and leave the rest.
  StrCpy $0 $INSTDIR 16 -16
  StrCmp $0 "B+ Offline Share" 0 notours
    RMDir /r "$INSTDIR"
    Goto donedir
  notours:
    Delete "$INSTDIR\bplus-share.exe"
    Delete "$INSTDIR\bplus-share-icon-1.0.35.ico"
    Delete "$INSTDIR\Uninstall B+ Offline Share.exe"
  donedir:
  !insertmacro DeleteShortcutIfOurs "$DESKTOP\B+ Offline Share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SENDTO\B+ Share.lnk"
  !insertmacro DeleteShortcutIfOurs "$SMPROGRAMS\Bplus Software\B+ Offline Share.lnk"
  ; parent folders are shared with other B+ programs: remove only when empty
  RMDir "$SMPROGRAMS\Bplus Software"
  RMDir "$LOCALAPPDATA\Programs\Bplus Software"
  !insertmacro RemoveOwnedLegacyLinks
  ; 1.0.33: never leave a boot launch behind: the managed login entry plus
  ; every legacy name, and any Startup shortcut.
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.bplus.share"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "B+ Offline Share"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "bplus-share"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "bplus-share.exe"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\BPlusOfflineShare"
SectionEnd
