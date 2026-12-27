@echo off
setlocal
cd /d "%~dp0.."
if /i "%~1"=="x64" (set "ARCH=x64") else if /i "%~1"=="x86" (set "ARCH=x86") else exit /b 2
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
for /f "usebackq tokens=*" %%v in (`"%VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VSROOT=%%v"
if not defined VSROOT (echo Visual Studio C++ tools are required. & exit /b 1)
call "%VSROOT%\Common7\Tools\VsDevCmd.bat" -arch=%ARCH% -host_arch=x64 -no_logo || exit /b 1
cmake -S native -B build\%ARCH% -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_TRY_COMPILE_CONFIGURATION=Release || exit /b 1
cmake --build build\%ARCH% --config Release || exit /b 1
