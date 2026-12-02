@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "%~dp0package.json" (echo [X] Extract the ZIP first: right-click it - "Extract All" - then run run.cmd from the extracted folder. & goto fail)
if not exist "%~dp0cases.json.gz" (echo [X] Extract the ZIP first. & goto fail)
echo ============================================================
echo  Jazam 3.3-H: rules on Google's official engine (Firebase Emulator)
echo  Demo project "demo-jazam" - does NOT touch your real database
echo ============================================================
echo.
where node >nul 2>nul || (echo [X] Node.js not found & goto fail)
where java >nul 2>nul || (echo [X] Java not found - install Temurin JDK 21+ & goto fail)
node -v
java -version 2>&1 | findstr /i "version"
echo.
echo [1/2] Installing tools (first time: a few minutes)...
call npm install --no-audit --no-fund --loglevel=error
if errorlevel 1 goto fail
if not exist "%~dp0node_modules\firebase-tools" (echo [X] npm install did not finish. & goto fail)
echo.
echo [2/2] Starting the emulator and replaying all rule checks...
call npx firebase emulators:exec --only database --project demo-jazam "node replay.mjs"
if errorlevel 1 goto fail
echo.
echo ============================================================
echo  DONE. Send the file emulator-results.json (in this folder).
echo ============================================================
goto end
:fail
echo.
echo [X] Stopped. Send a screenshot of this window (or copy its text).
:end
echo.
pause
