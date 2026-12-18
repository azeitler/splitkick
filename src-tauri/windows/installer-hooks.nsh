; Splitkick NSIS installer hooks (bundle.windows.nsis.installerHooks).
;
; The installer uses installMode "both": the user picks "only for me"
; (%LOCALAPPDATA%\Splitkick) or "all users" (Program Files). Tauri includes
; this file before its MultiUser.nsh settings, so the defines below apply.
;
; Stock MultiUser.nsh picks "all users" for admins unless HKCU has the value
; "CurrentUser" under the uninstall key. Splitkick 1.5.0 installed per user
; without that value, so its first passive update would install a second copy
; into Program Files. Defaulting to "only for me" keeps those installs in place.
!define MULTIUSER_INSTALLMODE_DEFAULT_CURRENTUSER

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
