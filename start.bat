@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

rem 选一个可用的 node 来执行 dev-start.mjs（node 低于 22 时脚本会自动切换到本机已装的 22+）
set "NODE_CMD="
if defined MEDCHAT_NODE set "MEDCHAT_NODE=%MEDCHAT_NODE:"=%"
if defined MEDCHAT_NODE if exist "%MEDCHAT_NODE%" set "NODE_CMD=%MEDCHAT_NODE%"
if not defined NODE_CMD (
  for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_CMD set "NODE_CMD=%%i"
)
if not defined NODE_CMD (
  for /d %%d in ("%USERPROFILE%\.workbuddy\binaries\node\versions\*") do if not defined NODE_CMD if exist "%%d\node.exe" set "NODE_CMD=%%d\node.exe"
)
if not defined NODE_CMD (
  if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_CMD=%ProgramFiles%\nodejs\node.exe"
)
if not defined NODE_CMD (
  echo [MedChat] 未找到 Node.js，请先安装 Node.js 22 或更高版本：https://nodejs.org/zh-cn/download
  pause
  exit /b 1
)

"%NODE_CMD%" scripts\dev-start.mjs %*
if errorlevel 1 (
  echo.
  echo [MedChat] 启动失败，请查看上方错误信息。可用 start.bat --help 查看参数。
  pause
  exit /b 1
)
