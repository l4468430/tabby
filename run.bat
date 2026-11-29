@echo off
rem Start Tabby from source on Windows (development mode).
rem Usage: run.bat [extra arguments for electron...]
setlocal
cd /d "%~dp0"

where yarn >nul 2>nul
if errorlevel 1 (
    echo yarn was not found. Install Node.js and Yarn 1 first: https://yarnpkg.com
    pause
    exit /b 1
)
if not exist "node_modules\" (
    echo Dependencies are not installed yet. Run this first: yarn
    pause
    exit /b 1
)
if not exist "app\dist\main.js" (
    echo Tabby has not been built yet. Run this first: yarn run build
    pause
    exit /b 1
)

call yarn start %*
if errorlevel 1 (
    echo.
    echo Tabby exited with an error.
    pause
    exit /b 1
)
endlocal
