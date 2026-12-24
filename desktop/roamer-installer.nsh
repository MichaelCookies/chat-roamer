!ifndef nsProcess::FindProcess
  !include "nsProcess.nsh"
!endif

# 绕过 electron-builder 26.x 在 UAC 提权内层实例跳过进程关闭检查及卸载器路径变量未初始化的缺陷，
# 直接通过 Unicode 原生 nsProcess 与系统绝对路径 taskkill 结束托盘主程序与无窗口 ELECTRON_RUN_AS_NODE 桥接进程。
!macro customCheckAppRunning
  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
  ${If} $R0 == 0
    StrCpy $R1 0
    roamer_kill_loop:
      IntOp $R1 $R1 + 1
      ${nsProcess::KillProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      nsExec::Exec '"$SYSDIR\taskkill.exe" /F /T /IM "${APP_EXECUTABLE_FILENAME}"'
      Pop $R0
      Sleep 500
      ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0
      ${If} $R0 == 0
        ${If} $R1 >= 5
          MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDRETRY IDRETRY roamer_reset_retry
          ${nsProcess::Unload}
          Quit
          roamer_reset_retry:
            StrCpy $R1 0
        ${EndIf}
        Sleep 600
        Goto roamer_kill_loop
      ${EndIf}
  ${EndIf}
  ${nsProcess::Unload}
!macroend

!macro customInit
  !ifndef BUILD_UNINSTALLER
    !ifndef ONE_CLICK
      ${If} ${UAC_IsInnerInstance}
      ${OrIf} ${Silent}
      ${OrIf} ${isUpdated}
        !insertmacro customCheckAppRunning
      ${EndIf}
    !else
      ${If} ${Silent}
      ${OrIf} ${isUpdated}
        !insertmacro customCheckAppRunning
      ${EndIf}
    !endif
  !endif
!macroend

!macro customUnInit
  ${If} ${Silent}
    !insertmacro customCheckAppRunning
  ${EndIf}
!macroend
