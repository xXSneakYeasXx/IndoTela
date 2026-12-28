; Uninstalling for good (not an update) also removes the administrator task and the start with Windows
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec '"$SYSDIR\schtasks.exe" /delete /tn "IndoTela" /f'
    Pop $0
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "IndoTela"
    StrCpy $2 '"$INSTDIR\'
    StrLen $1 $2
    StrCpy $3 $0 $1
    ${if} $3 == $2
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "IndoTela"
    ${endIf}
  ${endIf}
!macroend
