@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
if not exist "runtime\node\node.exe" (
  echo 请先将整个 ZIP 解压，再双击此文件。
  pause
  popd
  exit /b 1
)
"runtime\node\node.exe" "launch.mjs"
set "onlynote_exit=%ERRORLEVEL%"
popd
if not "%onlynote_exit%"=="0" pause
exit /b %onlynote_exit%
