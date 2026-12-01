@echo off
rem Build Tabby release installers on Windows: a setup .exe and a portable .zip, in dist\.
rem Usage: build-release.bat [--skip-build] [--dry-run]
rem   --skip-build    package what `yarn run build` made before, without building again
rem   --dry-run       check everything and show the steps, without running them
rem Environment:
rem   ARCH=arm64      build for Windows on ARM; x64 by default
setlocal
cd /d "%~dp0"

set SKIP_BUILD=
set DRY_RUN=
:args
if "%~1"=="" goto :args-done
if /i "%~1"=="--skip-build" (
    set SKIP_BUILD=1
) else if /i "%~1"=="--dry-run" (
    set DRY_RUN=1
) else (
    echo Unknown argument: %1
    echo Usage: build-release.bat [--skip-build] [--dry-run]
    exit /b 1
)
shift
goto :args
:args-done

where yarn >nul 2>nul
if errorlevel 1 (
    echo yarn was not found. Install Node.js and Yarn 1 first: https://yarnpkg.com
    exit /b 1
)
if not exist "node_modules\" (
    echo Dependencies are not installed yet. Run this first: yarn
    exit /b 1
)
rem the version comes from the nearest git tag (scripts\vars.mjs)
git describe --tags >nul 2>nul
if errorlevel 1 (
    echo This checkout has no git tags, and the version is made from the nearest one.
    echo Fetch them once: git fetch https://github.com/Eugeny/tabby.git --tags
    exit /b 1
)
if not defined ARCH set ARCH=x64
for /f "delims=" %%v in ('git describe --tags') do set VERSION=%%v

echo Building Tabby %VERSION:~1% for Windows %ARCH%
echo.

rem === The Visual C++ Redistributable ============================================================
rem The setup program installs it on machines that lack the runtime, which the native modules
rem need; the installer script embeds it from here, so packaging fails without it.
set "VCURL=https://aka.ms/vs/17/release/vc_redist.x64.exe"
if "%ARCH%"=="arm64" set "VCURL=https://aka.ms/vs/17/release/vc_redist.arm64.exe"
set VCREDIST_OK=
if exist "build\vc_redist.exe" for %%f in ("build\vc_redist.exe") do if %%~zf GTR 1000000 set VCREDIST_OK=1
if defined VCREDIST_OK goto :uac
echo Downloading the Visual C++ Redistributable to build\vc_redist.exe ...
curl.exe -fL -o "build\vc_redist.exe" "%VCURL%"
if errorlevel 1 (
    del "build\vc_redist.exe" 2>nul
    echo Could not download it. Download it by hand and put it at build\vc_redist.exe: %VCURL%
    goto :failed
)
for %%f in ("build\vc_redist.exe") do if %%~zf LEQ 1000000 (
    del "build\vc_redist.exe" 2>nul
    echo What was downloaded is not the Visual C++ Redistributable. Download it by hand and put it at build\vc_redist.exe: %VCURL%
    goto :failed
)

rem === UAC.exe ======================================================================================
rem With it Tabby can ask for administrator rights. It is built from tabby-uac with the C++ build
rem tools of Visual Studio; without them the release is made all the same, and just cannot elevate.
:uac
if exist "extras\UAC.exe" goto :steps
call :build-uac

rem === The steps of HACKING.md, "Building an installer" ==========================================
:steps
call :step "yarn run build" "%SKIP_BUILD%" "the app and every plugin, with webpack" || goto :failed
call :step "node scripts/prepackage-plugins.mjs" "" "the plugins, each with its production dependencies, into builtin-plugins\" || goto :failed
call :step "node scripts/build-windows.mjs" "" "the installers, with electron-builder" || goto :failed
if defined DRY_RUN (
    echo.
    echo A dry run: nothing was built. Run this again without --dry-run.
    exit /b 0
)

echo.
echo Done. The installers are in dist\:
dir /b dist\tabby-*.exe dist\tabby-*.zip 2>nul
exit /b 0

rem Runs a step, unless it is skipped or this is a dry run; comes back with 1 when it failed
:step
rem %1 the command, %2 "1" to skip it, %3 what it does
if "%~2"=="1" exit /b 0
if defined DRY_RUN (
    echo Would run: %~1
    exit /b 0
)
echo === %~3 ...
call %~1
if errorlevel 1 exit /b 1
echo.
exit /b 0

:build-uac
rem the path of vswhere holds parentheses, which a for loop takes as its own unless it goes in late
setlocal enabledelayedexpansion
set "MSBUILD="
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if exist "!VSWHERE!" for /f "usebackq delims=" %%i in (`""!VSWHERE!" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -find MSBuild\**\Bin\MSBuild.exe"`) do if not defined MSBUILD set "MSBUILD=%%i"
if defined MSBUILD (
    echo Building extras\UAC.exe ...
    "!MSBUILD!" tabby-uac\UAC.sln /p:Configuration=Release /p:Platform=x64 /p:PlatformToolset=v143 /p:WindowsTargetPlatformVersion=10.0 /verbosity:minimal
    if errorlevel 1 goto :no-uac
) else goto :no-uac
set "UACBUILT="
for /f "delims=" %%f in ('dir /s /b tabby-uac\UAC.exe 2^>nul ^| findstr /i /e "\\Release\\UAC.exe"') do set "UACBUILT=%%f"
if not defined UACBUILT goto :no-uac
copy /y "!UACBUILT!" "extras\UAC.exe" >nul
endlocal
exit /b 0
:no-uac
echo.
echo Note: extras\UAC.exe was not built, so this release cannot ask for administrator rights.
echo       Building it takes the "Desktop development with C++" tools of Visual Studio.
echo.
exit /b 0

:failed
echo.
echo The build stopped with an error.
echo Should a native module have failed with MSB8040, install "MSVC v143 - VS 2022 C++ x64/x86
echo Spectre-mitigated libs" in the Visual Studio Installer and run this again.
echo Should a download have timed out, the packaging fetches Electron and its tools from GitHub, and
echo gives up after ten minutes on a slow link: run this again, for what was fetched is kept.
echo ELECTRON_BUILDER_BINARIES_MIRROR points the tools at a mirror, for those who have one.
pause
exit /b 1
