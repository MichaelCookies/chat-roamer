!ifndef nsProcess::FindProcess
  !include "nsProcess.nsh"
!endif
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"
!ifndef BUILD_UNINSTALLER
  !include "StrContains.nsh"
!endif

!ifndef ROAMER_ENGLISH_NAME
  !define ROAMER_ENGLISH_NAME "ChatRoamer"
!endif
!ifndef ROAMER_DATA_FOLDER_NAME
  !define ROAMER_DATA_FOLDER_NAME "ChatRoamer"
!endif
!ifndef ROAMER_UPDATER_CACHE_DIR
  !define ROAMER_UPDATER_CACHE_DIR "chat-roamer-updater"
!endif
!ifndef ROAMER_INSTALLER_UI_DIR
  !define ROAMER_INSTALLER_UI_DIR "${PROJECT_DIR}\build\default\installer-ui"
!endif

!ifndef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_GUIINIT RoamerOnGuiInit
!else
  !define MUI_CUSTOMFUNCTION_UNGUIINIT un.RoamerOnGuiInit
!endif

!macro customHeader
  ManifestDPIAware true
  AutoCloseWindow true
  !ifndef BUILD_UNINSTALLER
    !insertmacro RoamerDeclareInstallerUiFunctions
  !else
    !insertmacro RoamerDeclareUninstallerUiFunctions
  !endif
!macroend

# ---------------------------------------------------------------------------
# 驻留主进程与后台无窗口桥接进程安全清理（支持 UAC 提权内层实例与静默升级/卸载）
# ---------------------------------------------------------------------------
!macro customCheckAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    StrCpy $R1 0
    roamer_kill_loop:
      IntOp $R1 $R1 + 1
      ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"'
      Pop $R0
      Sleep 450
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 == 0
        ${If} $R1 >= 5
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDRETRY IDRETRY roamer_reset_retry
          ${nsProcess::Unload}
          Quit
          roamer_reset_retry:
            StrCpy $R1 0
        ${EndIf}
        Sleep 550
        Goto roamer_kill_loop
      ${EndIf}
  ${EndIf}
  ${nsProcess::Unload}
!macroend

!macro customInit
  !ifndef BUILD_UNINSTALLER
    StrCpy $roamerWantDesktopShortcut "1"
    StrCpy $roamerUseFallbackUi ""
    StrCpy $roamerConfirmedInOuter "0"
    StrCpy $roamerChosenInstDir ""
    ${StdUtils.GetParameter} $0 "roamer-elevated" "0"
    ${If} $0 == "1"
      StrCpy $roamerConfirmedInOuter "1"
      ${If} ${isForCurrentUser}
        StrCpy $roamerSelectedScope "user"
      ${Else}
        StrCpy $roamerSelectedScope "all"
      ${EndIf}
      ${StdUtils.GetParameter} $roamerWantDesktopShortcut "roamer-shortcut" "1"
      ${StdUtils.GetParameter} $roamerUseFallbackUi "roamer-fallback" "0"
      !insertmacro GetDParameter $R0
      ${If} $R0 != ""
        StrCpy $INSTDIR "$R0"
        StrCpy $roamerChosenInstDir "$R0"
      ${Else}
        StrCpy $roamerChosenInstDir "$INSTDIR"
      ${EndIf}
    ${EndIf}
    ${If} ${Silent}
    ${OrIf} ${isUpdated}
      !insertmacro customCheckAppRunning
    ${EndIf}
  !endif
!macroend

!macro customUnInit
  StrCpy $roamerCleanAppData "0"
  StrCpy $roamerUseFallbackUi ""
  StrCpy $roamerUnConfirmedInOuter "0"
  ${StdUtils.GetParameter} $0 "roamer-un-elevated" "0"
  ${If} $0 == "1"
    StrCpy $roamerUnConfirmedInOuter "1"
    StrCpy $roamerUnTargetScope "all"
    ${StdUtils.GetParameter} $roamerCleanAppData "roamer-clean" "0"
    ${StdUtils.GetParameter} $roamerUseFallbackUi "roamer-fallback" "0"
  ${EndIf}
  ${If} ${Silent}
    !insertmacro customCheckAppRunning
  ${EndIf}
!macroend

# ---------------------------------------------------------------------------
# WebView2 模式下彻底隐身底层 #32770 宿主窗口（避免启动首帧闪白与双任务栏图标）
# 自动化无头测试模式下将原生回退窗口移至屏幕外并禁用焦点激活，严防抢占用户前台焦点
# ---------------------------------------------------------------------------
!macro RoamerApplyHeadlessParentIfNeeded
  ReadEnvStr $1 "ROAMER_E2E_HEADLESS"
  ${If} $1 == "1"
    System::Call 'USER32::GetWindowLongW(p $HWNDPARENT, i -20) i .r0'
    IntOp $0 $0 & 0xFFF3FFFF
    IntOp $0 $0 | 0x08000080
    System::Call 'USER32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'
    System::Call 'USER32::SetWindowPos(p $HWNDPARENT, p 0, i 25000, i 25000, i 0, i 0, i 0x0015)'
  ${EndIf}
!macroend

!macro RoamerCloakNsisParentWindow
  System::Call 'USER32::GetWindowLongW(p $HWNDPARENT, i -20) i .r0'
  ; 移除 WS_EX_APPWINDOW (0x00040000)，开启 WS_EX_LAYERED (0x00080000) | WS_EX_TOOLWINDOW (0x00000080)
  IntOp $0 $0 & 0xFFFBFFFF
  IntOp $0 $0 | 0x00080080
  System::Call 'USER32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'
  System::Call 'USER32::SetLayeredWindowAttributes(p $HWNDPARENT, i 0, i 0, i 2)'
  ShowWindow $HWNDPARENT ${SW_HIDE}
!macroend

!macro RoamerUncloakNsisParentWindow
  ReadEnvStr $1 "ROAMER_E2E_HEADLESS"
  ${If} $1 == "1"
    System::Call 'USER32::GetWindowLongW(p $HWNDPARENT, i -20) i .r0'
    IntOp $0 $0 & 0xFFF3FFFF
    IntOp $0 $0 | 0x08000080
    System::Call 'USER32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'
    System::Call 'USER32::SetWindowPos(p $HWNDPARENT, p 0, i 25000, i 25000, i 0, i 0, i 0x0015)'
    System::Call 'USER32::ShowWindow(p $HWNDPARENT, i 4)'
  ${Else}
    System::Call 'USER32::GetWindowLongW(p $HWNDPARENT, i -20) i .r0'
    IntOp $0 $0 & 0xFFF7FF7F
    IntOp $0 $0 | 0x00040000
    System::Call 'USER32::SetWindowLongW(p $HWNDPARENT, i -20, i r0)'
    ShowWindow $HWNDPARENT ${SW_SHOWNORMAL}
  ${EndIf}
!macroend

# ===========================================================================
# 安装器流程（Pass 2: !ifndef BUILD_UNINSTALLER）
# ===========================================================================
!ifndef BUILD_UNINSTALLER

Var roamerUseFallbackUi
Var roamerConfirmedInOuter
Var roamerSelectedScope
Var roamerChosenInstDir
Var roamerWantDesktopShortcut

!macro customWelcomePage
  PageEx custom
    PageCallbacks RoamerSetupPageCreate
    Caption " "
  PageExEnd
!macroend

!macro customInstallMode
  ${If} $roamerUseFallbackUi == "0"
    ${If} $roamerSelectedScope == "all"
      StrCpy $isForceMachineInstall "1"
      StrCpy $isForceCurrentInstall "0"
    ${ElseIf} $roamerSelectedScope == "user"
      StrCpy $isForceMachineInstall "0"
      StrCpy $isForceCurrentInstall "1"
    ${EndIf}
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  !define MUI_PAGE_CUSTOMFUNCTION_PRE RoamerFallbackDirectoryPre
  !insertmacro MUI_PAGE_DIRECTORY
  !define MUI_PAGE_CUSTOMFUNCTION_PRE RoamerInstFilesPre
!macroend

!macro customInstall
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    ${If} $roamerWantDesktopShortcut == "0"
      ${If} ${FileExists} "$newDesktopLink"
        WinShell::UninstShortcut "$newDesktopLink"
        Delete "$newDesktopLink"
        System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro customFinishPage
  PageEx custom
    PageCallbacks RoamerFinishPageCreate
    Caption " "
  PageExEnd
!macroend

!macro RoamerDeclareInstallerUiFunctions

Var roamerDefaultMachineDir
Var roamerDefaultUserDir
Var roamerReqKb
Var roamerIsAdminFlag
Var roamerFallbackFinishDlg
Var roamerFallbackRunCheckbox

Function RoamerComputeDefaultDirs
  ${If} $perMachineInstallationFolder != ""
    StrCpy $roamerDefaultMachineDir "$perMachineInstallationFolder"
  ${Else}
    StrCpy $0 "$PROGRAMFILES"
    !ifdef APP_64
      ${If} ${RunningX64}
        StrCpy $0 "$PROGRAMFILES64"
      ${EndIf}
    !endif
    StrCpy $roamerDefaultMachineDir "$0\${APP_FILENAME}"
  ${EndIf}

  ${If} $perUserInstallationFolder != ""
    StrCpy $roamerDefaultUserDir "$perUserInstallationFolder"
  ${Else}
    SetShellVarContext current
    StrCpy $roamerDefaultUserDir "$LOCALAPPDATA\Programs\${APP_FILENAME}"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
  ${EndIf}
FunctionEnd

Function RoamerOnGuiInit
  SetAutoClose true
  InitPluginsDir
  CreateDirectory "$PLUGINSDIR\roamer-ui"

  ${If} $roamerUseFallbackUi == ""
    roamer_webview2::CheckAndPrepareRuntime /NOUNLOAD "${PRODUCT_NAME}"
    Pop $0
    ${If} $0 == "ok"
      StrCpy $roamerUseFallbackUi "0"
    ${ElseIf} $0 == "fallback"
      StrCpy $roamerUseFallbackUi "1"
    ${Else}
      roamer_webview2::CloseUi
      Quit
    ${EndIf}
  ${EndIf}

  ${If} $roamerUseFallbackUi == "0"
    File "/oname=$PLUGINSDIR\roamer-ui\installer.html" "${ROAMER_INSTALLER_UI_DIR}\installer.html"
    !insertmacro RoamerCloakNsisParentWindow
  ${Else}
    !insertmacro RoamerApplyHeadlessParentIfNeeded
  ${EndIf}
FunctionEnd

Function RoamerSetupPageCreate
  ${If} ${Silent}
  ${OrIf} ${isUpdated}
    Abort
  ${EndIf}

  ${If} $roamerUseFallbackUi == "1"
    Abort
  ${EndIf}

  ${If} $roamerConfirmedInOuter == "1"
    Abort
  ${EndIf}

  Call RoamerComputeDefaultDirs
  SectionGetSize 0 $roamerReqKb
  !ifdef ESTIMATED_SIZE
    ${If} $roamerReqKb <= 0
      StrCpy $roamerReqKb "${ESTIMATED_SIZE}"
    ${EndIf}
  !endif
  ${If} ${UAC_IsAdmin}
    StrCpy $roamerIsAdminFlag "1"
  ${Else}
    StrCpy $roamerIsAdminFlag "0"
  ${EndIf}

  ${If} $installMode == "all"
    StrCpy $roamerSelectedScope "all"
  ${Else}
    StrCpy $roamerSelectedScope "user"
  ${EndIf}

  roamer_setup_modal_loop:
  roamer_webview2::ShowSetupModal /NOUNLOAD \
    "install" \
    "$PLUGINSDIR\roamer-ui\installer.html" \
    "$roamerSelectedScope" \
    "$INSTDIR" \
    "$roamerDefaultMachineDir" \
    "$roamerDefaultUserDir" \
    "${APP_FILENAME}" \
    "$roamerReqKb" \
    "$roamerIsAdminFlag" \
    "$hasPerMachineInstallation" \
    "$hasPerUserInstallation" \
    "$roamerWantDesktopShortcut" \
    "${PRODUCT_NAME}"
  Pop $0

  ${If} $0 == "fallback"
    StrCpy $roamerUseFallbackUi "1"
    roamer_webview2::CloseUi
    !insertmacro RoamerUncloakNsisParentWindow
    Abort
  ${EndIf}

  ${If} $0 != "start"
    roamer_webview2::CloseUi
    Quit
  ${EndIf}

  Pop $roamerSelectedScope
  Pop $roamerChosenInstDir
  Pop $roamerWantDesktopShortcut

  ; 当选择了所有用户安装且当前未提权时，直接在 Create 回调内通过显式命令行参数拉起提权内层进程直入第 2 步
  ; （绝不依赖 NSIS 自建窗口下不会触发的 Leave 死回调，也不会在用户取消 UAC 前提前杀掉运行中的应用）
  ${If} $roamerSelectedScope == "all"
    StrCpy $1 "$roamerIsAdminFlag"
    ReadEnvStr $2 "ROAMER_E2E_SIMULATE_NON_ADMIN"
    ${If} $2 == "1"
      StrCpy $1 "0"
    ${EndIf}
    ${If} $1 == "0"
      StrLen $2 "$roamerChosenInstDir"
      ${If} $2 <= 3
        StrCpy $roamerChosenInstDir "$roamerChosenInstDir\${APP_FILENAME}"
      ${EndIf}
      roamer_webview2::LaunchElevatedStep2 /NOUNLOAD \
        "$EXEPATH" \
        "--roamer-elevated=1 --allusers --roamer-shortcut=$roamerWantDesktopShortcut /D=$roamerChosenInstDir"
      Pop $2
      ${If} $2 == "elevated"
        !insertmacro quitSuccess
      ${EndIf}
      ${If} $2 != "cancelled"
        MessageBox MB_ICONSTOP|MB_TOPMOST|MB_SETFOREGROUND "请求管理员权限失败 ($2)"
      ${EndIf}
      Goto roamer_setup_modal_loop
    ${EndIf}
  ${EndIf}
FunctionEnd

Function RoamerFallbackDirectoryPre
  ${If} ${isUpdated}
  ${OrIf} $roamerUseFallbackUi == "0"
    Abort
  ${EndIf}
FunctionEnd

Function RoamerInstFilesPre
  ${If} $roamerUseFallbackUi == "0"
    ${If} $roamerChosenInstDir != ""
      StrCpy $INSTDIR "$roamerChosenInstDir"
    ${EndIf}
    ; 防止用户直接填写盘符根目录 (如 D:\) 导致卸载时污染根目录：仅在盘符根路径长度 <= 3 时补齐子目录
    StrLen $0 "$INSTDIR"
    ${If} $0 <= 3
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      StrCpy $roamerChosenInstDir "$INSTDIR"
    ${EndIf}
    ${IfNot} ${Silent}
      roamer_webview2::BeginProgressOnly /NOUNLOAD \
        "install" \
        "$PLUGINSDIR\roamer-ui\installer.html" \
        "$INSTDIR" \
        "$roamerWantDesktopShortcut" \
        "${PRODUCT_NAME}"
      Pop $0
      ${If} $0 == "fallback"
        StrCpy $roamerUseFallbackUi "1"
        roamer_webview2::CloseUi
        !insertmacro RoamerUncloakNsisParentWindow
      ${EndIf}
    ${EndIf}
  ${Else}
    ${StrContains} $0 "${APP_FILENAME}" "$INSTDIR"
    ${If} $0 == ""
      StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
    ${EndIf}
  ${EndIf}
FunctionEnd

Function RoamerLaunchInstalledApp
  ${If} ${isUpdated}
    StrCpy $1 "--updated"
  ${Else}
    StrCpy $1 ""
  ${EndIf}
  StrCpy $2 "$launchLink"
  ${If} $2 == ""
  ${OrIfNot} ${FileExists} "$2"
    StrCpy $2 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${EndIf}
  ReadEnvStr $3 "ROAMER_E2E_HEADLESS"
  ${If} $3 == "1"
    Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" $1'
  ${ElseIf} ${UAC_IsAdmin}
    ${StdUtils.ExecShellAsUser} $0 "$2" "open" "$1"
    ${If} $0 != "ok"
      ExecShell "open" "$2" "$1" SW_SHOWNORMAL
    ${EndIf}
  ${Else}
    ExecShell "open" "$2" "$1" SW_SHOWNORMAL
  ${EndIf}
FunctionEnd

Function RoamerFinishPageCreate
  ${If} ${Silent}
    Abort
  ${EndIf}

  ${If} ${isUpdated}
    ${If} ${isForceRun}
      Call RoamerLaunchInstalledApp
    ${EndIf}
    roamer_webview2::CloseUi
    Abort
  ${EndIf}

  ${If} $roamerUseFallbackUi == "0"
    roamer_webview2::ShowFinishModal /NOUNLOAD "$INSTDIR" "$roamerWantDesktopShortcut"
    Pop $0
    roamer_webview2::CloseUi
    ${If} $0 == "run"
      Call RoamerLaunchInstalledApp
    ${EndIf}
    !insertmacro quitSuccess
  ${Else}
    !insertmacro MUI_HEADER_TEXT "${PRODUCT_NAME} 已安装就绪" "程序已写入 $INSTDIR"
    nsDialogs::Create 1018
    Pop $roamerFallbackFinishDlg
    ${If} $roamerFallbackFinishDlg == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0u 8u 290u 28u "${PRODUCT_NAME} 已完成安装，原有本地会话归档与个人配置均已保留。"
    Pop $0
    ${NSD_CreateCheckbox} 0u 44u 220u 14u "立即运行 ${PRODUCT_NAME}"
    Pop $roamerFallbackRunCheckbox
    ${NSD_Check} $roamerFallbackRunCheckbox
    GetDlgItem $0 $HWNDPARENT 1
    SendMessage $0 ${WM_SETTEXT} 0 "STR:完成"
    GetDlgItem $0 $HWNDPARENT 2
    EnableWindow $0 0
    ShowWindow $0 ${SW_HIDE}
    GetDlgItem $0 $HWNDPARENT 3
    ShowWindow $0 ${SW_HIDE}
    nsDialogs::Show
    ${NSD_GetState} $roamerFallbackRunCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      Call RoamerLaunchInstalledApp
    ${EndIf}
  ${EndIf}
FunctionEnd

!macroend ; RoamerDeclareInstallerUiFunctions

!endif ; !ifndef BUILD_UNINSTALLER

# ===========================================================================
# 卸载器流程（Pass 1: !ifdef BUILD_UNINSTALLER）
# ===========================================================================
!ifdef BUILD_UNINSTALLER

Var roamerUseFallbackUi
Var roamerCleanAppData
Var roamerUnTargetScope
Var roamerUnConfirmedInOuter

!macro customUnWelcomePage
  UninstPage custom un.RoamerUnWelcomeCreate
!macroend

!macro customInstallMode
  ${If} $roamerUseFallbackUi == "0"
    ${If} $roamerUnTargetScope == "all"
      StrCpy $isForceMachineInstall "1"
      StrCpy $isForceCurrentInstall "0"
    ${ElseIf} $roamerUnTargetScope == "user"
      StrCpy $isForceMachineInstall "0"
      StrCpy $isForceCurrentInstall "1"
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ; 严格仅在交互式卸载（非静默、非覆盖升级）且用户显式打开开关时清理应用自身缓存目录
  ${IfNot} ${Silent}
  ${AndIfNot} ${isUpdated}
    ${If} $roamerCleanAppData == "1"
      ${If} $installMode == "all"
        SetShellVarContext current
      ${EndIf}
      ReadEnvStr $0 "ROAMER_TEST_APPDATA"
      ${If} $0 == ""
        StrCpy $0 "$APPDATA"
      ${EndIf}
      ReadEnvStr $1 "ROAMER_TEST_LOCALAPPDATA"
      ${If} $1 == ""
        StrCpy $1 "$LOCALAPPDATA"
      ${EndIf}
      ${If} "${ROAMER_DATA_FOLDER_NAME}" != ""
      ${AndIf} $0 != ""
        RMDir /r "$0\${ROAMER_DATA_FOLDER_NAME}"
      ${EndIf}
      ${If} "${ROAMER_UPDATER_CACHE_DIR}" != ""
      ${AndIf} $1 != ""
        RMDir /r "$1\${ROAMER_UPDATER_CACHE_DIR}"
      ${EndIf}
      ${If} $installMode == "all"
        SetShellVarContext all
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro customUninstallPage
  UninstPage custom un.RoamerUnFinishCreate
!macroend

!macro RoamerDeclareUninstallerUiFunctions

Var roamerUnIsAdminFlag
Var roamerUnMachineDir
Var roamerUnUserDir

Function un.RoamerOnGuiInit
  SetAutoClose true
  InitPluginsDir
  CreateDirectory "$PLUGINSDIR\roamer-ui"

  ${If} $roamerUseFallbackUi == ""
    roamer_webview2::CheckAndPrepareRuntime /NOUNLOAD "${PRODUCT_NAME}"
    Pop $0
    ${If} $0 == "ok"
      StrCpy $roamerUseFallbackUi "0"
    ${ElseIf} $0 == "fallback"
      StrCpy $roamerUseFallbackUi "1"
    ${Else}
      roamer_webview2::CloseUi
      Quit
    ${EndIf}
  ${EndIf}

  ${If} $roamerUseFallbackUi == "0"
    File "/oname=$PLUGINSDIR\roamer-ui\uninstaller.html" "${ROAMER_INSTALLER_UI_DIR}\uninstaller.html"
    !insertmacro RoamerCloakNsisParentWindow
  ${Else}
    !insertmacro RoamerApplyHeadlessParentIfNeeded
  ${EndIf}
FunctionEnd

Function un.RoamerUnWelcomeCreate
  ${If} ${Silent}
    Abort
  ${EndIf}

  ${If} $roamerUseFallbackUi == "1"
    Abort
  ${EndIf}

  ${If} $roamerUnConfirmedInOuter == "1"
    roamer_webview2::BeginProgressOnly /NOUNLOAD \
      "uninstall" \
      "$PLUGINSDIR\roamer-ui\uninstaller.html" \
      "$INSTDIR" \
      "$roamerCleanAppData" \
      "${PRODUCT_NAME}"
    Pop $0
    ${If} $0 == "fallback"
      StrCpy $roamerUseFallbackUi "1"
      roamer_webview2::CloseUi
      !insertmacro RoamerUncloakNsisParentWindow
    ${EndIf}
    Abort
  ${EndIf}

  ${If} ${UAC_IsAdmin}
    StrCpy $roamerUnIsAdminFlag "1"
  ${Else}
    StrCpy $roamerUnIsAdminFlag "0"
  ${EndIf}

  ${If} $installMode == "all"
    StrCpy $roamerUnTargetScope "all"
  ${Else}
    StrCpy $roamerUnTargetScope "user"
  ${EndIf}

  ${If} $perMachineInstallationFolder != ""
    StrCpy $roamerUnMachineDir "$perMachineInstallationFolder"
  ${Else}
    StrCpy $roamerUnMachineDir "$INSTDIR"
  ${EndIf}
  ${If} $perUserInstallationFolder != ""
    StrCpy $roamerUnUserDir "$perUserInstallationFolder"
  ${Else}
    StrCpy $roamerUnUserDir "$INSTDIR"
  ${EndIf}

  roamer_un_modal_loop:
  roamer_webview2::ShowSetupModal /NOUNLOAD \
    "uninstall" \
    "$PLUGINSDIR\roamer-ui\uninstaller.html" \
    "$roamerUnTargetScope" \
    "$INSTDIR" \
    "$roamerUnMachineDir" \
    "$roamerUnUserDir" \
    "${APP_FILENAME}" \
    "0" \
    "$roamerUnIsAdminFlag" \
    "$hasPerMachineInstallation" \
    "$hasPerUserInstallation" \
    "$roamerCleanAppData" \
    "${PRODUCT_NAME}"
  Pop $0

  ${If} $0 == "fallback"
    StrCpy $roamerUseFallbackUi "1"
    roamer_webview2::CloseUi
    !insertmacro RoamerUncloakNsisParentWindow
    Abort
  ${EndIf}

  ${If} $0 != "start"
    roamer_webview2::CloseUi
    Quit
  ${EndIf}

  Pop $roamerUnTargetScope
  Pop $1
  Pop $roamerCleanAppData

  ${If} $roamerUnTargetScope == "all"
  ${AndIf} $roamerUnIsAdminFlag == "0"
    roamer_webview2::LaunchElevatedStep2 /NOUNLOAD \
      "$EXEPATH" \
      "--roamer-un-elevated=1 --allusers --roamer-clean=$roamerCleanAppData _?=$INSTDIR"
    Pop $2
    ${If} $2 == "elevated"
      !insertmacro quitSuccess
    ${EndIf}
    ${If} $2 != "cancelled"
      MessageBox MB_ICONSTOP|MB_TOPMOST|MB_SETFOREGROUND "请求管理员权限失败 ($2)"
    ${EndIf}
    Goto roamer_un_modal_loop
  ${EndIf}
FunctionEnd

Function un.RoamerUnFinishCreate
  ${If} ${Silent}
  ${OrIf} $roamerUseFallbackUi == "1"
    Abort
  ${EndIf}

  roamer_webview2::ShowFinishModal /NOUNLOAD "$INSTDIR" "$roamerCleanAppData"
  Pop $0
  roamer_webview2::CloseUi
  !insertmacro quitSuccess
FunctionEnd

!macroend ; RoamerDeclareUninstallerUiFunctions

!endif ; !ifdef BUILD_UNINSTALLER
