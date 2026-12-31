; Extra steps for the Windows installer (included by electron-builder).

; "Start with Windows" adds a sign-in entry named after the app id. Remove it on
; uninstall if it points at the installed copy. An upgrade also runs the old
; uninstaller (with --updated), which must leave the entry alone.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    StrCpy $1 $0 1
    ${if} $1 == '"'
      StrCpy $0 $0 "" 1
    ${endIf}
    StrLen $2 "$INSTDIR\"
    StrCpy $1 $0 $2
    ${if} $1 == "$INSTDIR\"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    ${endIf}
  ${endIf}
!macroend

; electron-builder keeps a ~100 MB copy of the installer to download later
; updates as differences. Orchard always downloads the whole installer, so don't
; leave it behind.
!macro customInstall
  !ifdef APP_INSTALLER_STORE_FILE
    Delete "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}"
    ${GetParent} "$LOCALAPPDATA\${APP_INSTALLER_STORE_FILE}" $0
    RMDir "$0" ; only if it's empty
  !endif
!macroend
