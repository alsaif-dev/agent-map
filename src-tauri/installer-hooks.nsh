; What the installer does beyond Tauri's own. Macro bodies are read where Tauri inserts them.

!define AGENTMAP_RUN "Software\Microsoft\Windows\CurrentVersion\Run"
!define AGENTMAP_APPROVED "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"

; A "Start with Windows" entry of another copy, which Tauri's uninstaller would remove by name.
Var OtherAutostart

!macro NSIS_HOOK_PREFINISHPAGE
  ; The desktop shortcut is there to tick, not ticked.
  !define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  StrCpy $OtherAutostart ""
  ${If} $UpdateMode <> 1
    ; Takes the mod out of Claude Code, only where it is read from this folder, which is about to go.
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --disconnect'
    ReadRegStr $0 HKCU "${AGENTMAP_RUN}" "${PRODUCTNAME}"
    ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe"'
      DeleteRegValue HKCU "${AGENTMAP_RUN}" "${PRODUCTNAME}"
      DeleteRegValue HKCU "${AGENTMAP_APPROVED}" "${PRODUCTNAME}"
    ${Else}
      StrCpy $OtherAutostart $0
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $OtherAutostart != ""
    WriteRegStr HKCU "${AGENTMAP_RUN}" "${PRODUCTNAME}" $OtherAutostart
  ${EndIf}
!macroend
