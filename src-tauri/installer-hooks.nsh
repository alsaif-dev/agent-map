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
  ; Tauri looks for a running app only after this hook. An uninstall cancelled there must leave everything
  ; as it was, so it is looked for first here; Tauri's own look then finds none.
  !insertmacro CheckIfAppIsRunning "$INSTDIR\${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  StrCpy $OtherAutostart ""
  ${If} $UpdateMode <> 1
    ; Takes the mod out of Claude Code, only where it is read from this folder, which is about to go.
    ; A failure is told and never stops the uninstall.
    ClearErrors
    ExecWait '"$INSTDIR\${MAINBINARYNAME}.exe" --disconnect' $0
    ${If} ${Errors}
    ${OrIf} $0 <> 0
      ${If} $PassiveMode <> 1
        MessageBox MB_OK|MB_ICONEXCLAMATION "Agent Map could not be disconnected from Claude Code. To disconnect it yourself, run these two commands:$\r$\n$\r$\nclaude plugin uninstall session-panel@agent-map$\r$\nclaude plugin marketplace remove agent-map" /SD IDOK
      ${EndIf}
    ${EndIf}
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
