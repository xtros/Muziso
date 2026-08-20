!macro customInit
  nsExec::Exec `taskkill /F /IM Muziso.exe`
!macroend

!macro NSIS_HOOK_POSTINSTALL
  SetOutPath "$INSTDIR"
  DetailPrint "Relocating GStreamer DLLs to application root..."
  CopyFiles /SILENT "$INSTDIR\resources\gstreamer\bin\*.dll" "$INSTDIR\"
  CopyFiles /SILENT "$INSTDIR\gstreamer\bin\*.dll" "$INSTDIR\"
  CopyFiles /SILENT "$INSTDIR\resources\*.dll" "$INSTDIR\"
!macroend

!macro customInstall
  SetOutPath "$INSTDIR"
  DetailPrint "Relocating GStreamer DLLs to application root..."
  CopyFiles /SILENT "$INSTDIR\resources\gstreamer\bin\*.dll" "$INSTDIR\"
  CopyFiles /SILENT "$INSTDIR\gstreamer\bin\*.dll" "$INSTDIR\"
  CopyFiles /SILENT "$INSTDIR\resources\*.dll" "$INSTDIR\"
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  nsExec::Exec `taskkill /F /IM Muziso.exe`
  Sleep 500
  Delete "$INSTDIR\*.dll"
!macroend





