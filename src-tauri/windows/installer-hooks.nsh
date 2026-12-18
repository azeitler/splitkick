; Splitkick NSIS installer hooks (bundle.windows.nsis.installerHooks).
;
; The installer uses installMode "both": the user picks "only for me"
; (%LOCALAPPDATA%\Programs\Splitkick; up to 1.5.0 %LOCALAPPDATA%\Splitkick) or
; "all users" (Program Files). Tauri includes this file before its MultiUser.nsh
; settings, so the defines below apply.
;
; Stock MultiUser.nsh picks "all users" for admins unless HKCU has the value
; "CurrentUser" under the uninstall key. Splitkick 1.5.0 installed per user
; without that value, so its first passive update would install a second copy
; into Program Files. Defaulting to "only for me" keeps those installs in place.
!define MULTIUSER_INSTALLMODE_DEFAULT_CURRENTUSER

; No UAC prompt for "only for me" (#152). Tauri's template builds a mixed-mode
; installer with the manifest level "highest": Windows then asks every admin,
; also for a per-user update that nobody is there to confirm. The manifest must
; say "user", and the installer asks for admin rights itself when it needs them.
;
; The template has no switch for this. MultiUser.nsh has an include guard, so
; include it here first, with the template's settings (installer.nsi, "Handle
; install mode"), and change the level after it. CI checks the built manifest
; (preflight.yml), so a Tauri upgrade cannot silently bring the prompt back.
!define MULTIUSER_MUI
!define MULTIUSER_INSTALLMODE_INSTDIR "Splitkick"
!define MULTIUSER_INSTALLMODE_COMMANDLINE
!define MULTIUSER_USE_PROGRAMFILES64
!define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\Splitkick"
!define MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME "CurrentUser"
!define MULTIUSER_INSTALLMODE_FUNCTION RestorePreviousInstallLocation
!define MULTIUSER_EXECUTIONLEVEL Highest
!include MultiUser.nsh
RequestExecutionLevel user
; The template defines these again.
!undef MULTIUSER_MUI
!undef MULTIUSER_INSTALLMODE_INSTDIR
!undef MULTIUSER_INSTALLMODE_COMMANDLINE
!undef MULTIUSER_USE_PROGRAMFILES64
!undef MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_KEY
!undef MULTIUSER_INSTALLMODE_DEFAULT_REGISTRY_VALUENAME
!undef MULTIUSER_INSTALLMODE_FUNCTION
!undef MULTIUSER_EXECUTIONLEVEL

; For an all-users install (asked for with /AllUsers, or the only one on this
; computer) without admin rights: run EXE again with admin rights, wait, quit.
; When the user refuses, this returns with the error flag set.
!macro ELEVATE_FOR_ALL_USERS UN_ UN EXE
  UserInfo::GetAccountType
  Pop $0
  ${If} $0 != "Admin"
    ${${UN_}GetParameters} $1
    ${${UN}StrStr} $2 $1 "/AllUsers"
    ${If} $2 == ""
      ${${UN}StrStr} $3 $1 "/CurrentUser"
      ReadRegStr $4 HKCU "${UNINSTKEY}" "CurrentUser"
      ${If} "$3$4" == ""
        ReadRegStr $2 HKLM "${UNINSTKEY}" "CurrentUser"
      ${EndIf}
    ${EndIf}
    ${If} $2 != ""
      ClearErrors
      ExecShellWait "runas" "${EXE}" "/AllUsers $1"
      ${IfNot} ${Errors}
        SetErrorLevel 0
        Quit
      ${EndIf}
      SetErrorLevel 1
      SetErrors
    ${Else}
      ClearErrors
    ${EndIf}
  ${Else}
    ClearErrors
  ${EndIf}
!macroend

!macroundef MULTIUSER_INIT
!macro MULTIUSER_INIT
  !insertmacro ELEVATE_FOR_ALL_USERS "" "" "$EXEPATH"
  ${If} ${Errors}
    ; The app that started this update has ended: start it again.
    ${GetOptions} $CMDLINE "/R" $0
    ${IfNot} ${Errors}
      ReadRegStr $0 HKLM "${MANUPRODUCTKEY}" ""
      ${GetOptions} $CMDLINE "/ARGS" $1
      nsis_tauri_utils::RunAsUser "$0\${MAINBINARYNAME}.exe" "$1"
    ${EndIf}
    Quit
  ${EndIf}
  !insertmacro MULTIUSER_INIT_CHECKS "" ""
  ; The page "only for me / all users" shows only for "Admin". Show it to an
  ; admin who runs without admin rights too; LeaveInstallMode then asks for them.
  UserInfo::GetOriginalAccountType
  Pop $MultiUser.Privileges
!macroend

!macroundef MULTIUSER_UNINIT
!macro MULTIUSER_UNINIT
  ; The uninstaller runs from a copy in %TEMP%: start the installed one.
  !insertmacro ELEVATE_FOR_ALL_USERS "un." "Un" "$INSTDIR\uninstall.exe"
  ${If} ${Errors}
    Quit
  ${EndIf}
  !insertmacro MULTIUSER_INIT_CHECKS Un un.
!macroend

!define MULTIUSER_PAGE_CUSTOMFUNCTION_LEAVE LeaveInstallMode
Function LeaveInstallMode
  ${If} $MultiUser.InstallMode == "AllUsers"
    UserInfo::GetAccountType
    Pop $0
    ${If} $0 != "Admin"
      ${GetParameters} $1
      ClearErrors
      ExecShell "runas" "$EXEPATH" "/AllUsers $1"
      ${If} ${Errors}
        Abort ; refused: stay on the page
      ${EndIf}
      Quit
    ${EndIf}
  ${Else}
    ; The next page can run the uninstaller of the old version. Up to 1.7.6 its
    ; manifest says "highest", and ExecWait cannot start that without admin rights.
    System::Call 'kernel32::SetEnvironmentVariable(t "__COMPAT_LAYER", t "RunAsInvoker")'
  ${EndIf}
FunctionEnd

; Close the app before Tauri's own check, which runs right after these hooks
; (#180). That check calls RmShutdown once and stops with "Failed to kill" when
; it returns an error: while the app is still ending, and on Windows on ARM
; without admin rights for every running app, because a system service keeps the
; exe open for the emulation. An update then leaves no app running. So end our
; processes here (the app, and MCP servers that run from the same exe), and wait
; until the exe can be replaced (about 30 s at most); the check finds nothing.
!macro CLOSE_RUNNING_APP
  ${IfNot} ${Silent}
  ${AndIf} $PassiveMode <> 1
  ${AndIf} $UpdateMode <> 1
    nsis_tauri_utils::FindProcess "${MAINBINARYNAME}.exe"
    Pop $0
    ${If} $0 = 0
      nsis_tauri_utils::StrReplace "$(appRunningOkKill)" "{{product_name}}" "${PRODUCTNAME}"
      Pop $1
      ${If} ${Cmd} `MessageBox MB_OKCANCEL $1 IDCANCEL`
        nsis_tauri_utils::StrReplace "$(appRunning)" "{{product_name}}" "${PRODUCTNAME}"
        Pop $1
        Abort $1
      ${EndIf}
    ${EndIf}
  ${EndIf}
  InitPluginsDir ; deleted when the installer ends
  StrCpy $R9 0
  ${Do}
    StrCpy $0 0
    !insertmacro RestartManager_StartSession $R0
    ${If} $R0 != ""
      !insertmacro RestartManager_RegisterFile $R0 "$INSTDIR\${MAINBINARYNAME}.exe"
      System::Call 'RSTRTMGR::RmGetList(p R0, *i .r1, *i .r2, p 0, *i .r3) i .r0'
      !insertmacro RestartManager_EndSession $R0
    ${EndIf}
    ${If} $0 = 0
    ${AndIf} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ; Windows can still lock the exe for a moment now or later, and the installer
      ; could then not overwrite it. Move it away: nobody can lock the free path.
      ClearErrors
      Rename "$INSTDIR\${MAINBINARYNAME}.exe" "$PLUGINSDIR\old-app.exe"
      ${If} ${Errors}
        StrCpy $0 ${ERROR_MORE_DATA}
      ${EndIf}
    ${EndIf}
    ${If} $0 <> ${ERROR_MORE_DATA} ; no process uses the exe, and its path is free
    ${OrIf} $R9 >= 300
      ${Break}
    ${EndIf}
    ${If} $UpdateMode <> 1
    ${OrIf} $R9 >= 30 ; the app that started this update gets 3 s to end itself
      nsis_tauri_utils::KillProcess "${MAINBINARYNAME}.exe"
      Pop $0
    ${EndIf}
    Sleep 100
    IntOp $R9 $R9 + 1
  ${Loop}
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; Only for the old uninstaller (LeaveInstallMode), not for the app we start.
  System::Call 'kernel32::SetEnvironmentVariable(t "__COMPAT_LAYER", p 0)'
  !insertmacro CLOSE_RUNNING_APP
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro CLOSE_RUNNING_APP
!macroend

; With the default above, MultiUser.nsh switches to "all users" only when HKLM
; has the value "CurrentUser" under the uninstall key (Tauri itself writes
; "AllUsers" there). Write that marker for per-machine installs, so updates and
; the uninstaller find them. The uninstaller deletes the key with the marker.
!macro NSIS_HOOK_POSTINSTALL
  ${If} $MultiUser.InstallMode == "AllUsers"
    WriteRegStr HKLM "${UNINSTKEY}" "CurrentUser" 1
  ${EndIf}
!macroend
