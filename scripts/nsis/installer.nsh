!macro customInit
  !ifdef HEXOS_ISO_BYTES
  StrCpy $1 ""
  ClearErrors
  FileOpen $0 "$EXEDIR\hexos-amd64.iso" r
  ${ifNot} ${Errors}
    FileSeek $0 0 END $1
    FileClose $0
  ${endif}
  ${if} $1 != "${HEXOS_ISO_BYTES}"
    MessageBox MB_OK|MB_ICONSTOP "Place the matching hexos-amd64.iso beside this installer, then run Setup again." /SD IDOK
    SetErrorLevel 1
    Quit
  ${endif}
  ${StdUtils.HashFile} $1 "SHA2-256" "$EXEDIR\hexos-amd64.iso"
  ${if} $1 != "${HEXOS_ISO_SHA256}"
    MessageBox MB_OK|MB_ICONSTOP "The HexOS image does not match this installer. Replace it with the image from the same release, then run Setup again." /SD IDOK
    SetErrorLevel 1
    Quit
  ${endif}
  !endif
!macroend

!macro customCheckAppRunning
  ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ; Test write access to this installation's image without modifying it.
    StrCpy $1 0
  hexigrid_check_app:
    System::Call 'kernel32::CreateFileW(w "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 7, p 0, i 3, i 0x80, p 0) p.r0'
    ${if} $0 == -1
      ${if} ${isUpdated}
      ${andIf} $1 < 20
        IntOp $1 $1 + 1
        Sleep 250
        Goto hexigrid_check_app
      ${endif}
      MessageBox MB_OK|MB_ICONEXCLAMATION "Setup cannot update or remove the selected HexiGrid installation. Quit that copy from the notification area and check write access to its installation folder, then try again." /SD IDOK
      SetErrorLevel 1
      Quit
    ${endif}
    System::Call 'kernel32::CloseHandle(p r0)'
  ${endif}
!macroend

!macro customInstall
  !ifdef HEXOS_ISO_BYTES
  AddSize ${HEXOS_ISO_KIB}
  StrCpy $0 "$EXEDIR\hexos-amd64.iso"
  StrCpy $1 "$INSTDIR\resources\guests\hexos-amd64.iso.pending"
  System::Call 'kernel32::CopyFileW(w r0, w r1, i 0) i.r2'
  ${if} $2 != 0
    ${StdUtils.HashFile} $3 "SHA2-256" "$INSTDIR\resources\guests\hexos-amd64.iso.pending"
    ${if} $3 != "${HEXOS_ISO_SHA256}"
      StrCpy $2 0
    ${endif}
  ${endif}
  ClearErrors
  ${if} $2 != 0
    Rename "$INSTDIR\resources\guests\hexos-amd64.iso.pending" "$INSTDIR\resources\guests\hexos-amd64.iso"
  ${endif}
  ${if} $2 == 0
  ${orIf} ${Errors}
    Delete "$INSTDIR\resources\guests\hexos-amd64.iso.pending"
    MessageBox MB_OK|MB_ICONSTOP "Setup could not copy and verify the HexOS image. Check free space and access to the install folder, then run Setup again." /SD IDOK
    SetErrorLevel 1
    Quit
  ${endif}
  !endif

  ${if} ${FileExists} "$newStartMenuLink"
    nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\notification\Set-HexiGridToastShortcut.ps1" -ShortcutPath "$newStartMenuLink" -AppUserModelId "Hexxis.Studios.HexiGrid" -ToastActivatorClsid "eb1fdd5b-8f70-4b5a-b230-998a2dc19303"`
    Pop $0
    ${if} $0 != 0
      DetailPrint "Windows call alerts could not be registered; calls remain available in HexiGrid."
    ${endif}
  ${else}
    DetailPrint "The Start Menu shortcut was not created; Windows call alerts could not be registered."
  ${endif}
  ; Public 0.1.2 requests a restart with --force-run. Use the installed
  ; executable even if Windows did not create a Start Menu shortcut.
  ${if} ${isUpdated}
  ${andIf} ${isForceRun}
  ${andIf} ${Silent}
    SetOutPath "$INSTDIR"
    ClearErrors
    Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --updated'
    ${if} ${Errors}
      SetErrorLevel 1
      Quit
    ${endif}
    !insertmacro quitSuccess
  ${endif}
!macroend

!macro customUnInstall
  ${ifNot} ${isUpdated}
    ReadRegStr $0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
    StrCpy $1 "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" --background"
    ${if} $0 == $1
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${APP_ID}"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "${APP_ID}"
    ${endIf}
  ${endIf}
!macroend
