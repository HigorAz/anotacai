; Included by the NSIS installer (electron-builder.yml, nsis.include). Anotacai installs for the current user
; only, so anotacai:// links are registered under HKCU, with the same command line the app writes itself
; (app.setAsDefaultProtocolClient in src/main/urlScheme.ts): after --, a link is never read as a switch.

!macro customInstall
  WriteRegStr HKCU "Software\Classes\anotacai" "" "URL:anotacai"
  WriteRegStr HKCU "Software\Classes\anotacai" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\anotacai\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Classes\anotacai"
!macroend
