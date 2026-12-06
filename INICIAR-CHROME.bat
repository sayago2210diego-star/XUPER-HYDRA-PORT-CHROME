@echo off
setlocal EnableExtensions
title Hydra Launcher - Servidor Local (Chrome / Edge)
cd /d "%~dp0"

call :find_node
call :find_ffmpeg

if "%NODE_EXE%"=="" goto :bootstrap
if "%FFMPEG_EXE%"=="" goto :bootstrap
goto :launch

:bootstrap
echo.
echo   ================================================================
echo      Hydra Launcher - Preparando componentes automaticos (primera vez)
echo   ================================================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\ensure-desktop-runtime.ps1"
if errorlevel 1 (
    echo.
    echo   [X] No se pudo preparar Node.js portable automaticamente.
    echo       Revisa tu conexion a internet o instala Node.js desde https://nodejs.org
    echo.
    pause
    exit /b 1
)
call :find_node
if "%NODE_EXE%"=="" (
    echo.
    echo   [X] No se encontro node.exe despues de la descarga.
    pause
    exit /b 1
)

:launch
echo.
echo   ================================================================
echo      Hydra Launcher - Modo Navegador Local (Chrome / Microsoft Edge)
echo   ================================================================
echo.
echo   Iniciando servidor local y abriendo el navegador...
echo   Deja esta ventana abierta mientras uses la app.
echo   Pulsa Ctrl+C para detener el servidor.
echo.

"%NODE_EXE%" "%~dp0tools\chrome-server.mjs" --open %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
    echo.
    echo   [X] El servidor termino con codigo %RC%.
    pause
)
exit /b %RC%

:find_node
set "NODE_EXE="
if exist "%~dp0tools\vendor\node.exe" (
    set "NODE_EXE=%~dp0tools\vendor\node.exe"
    exit /b 0
)
if exist "%LocalAppData%\XuperTV\runtime\node.exe" (
    set "NODE_EXE=%LocalAppData%\XuperTV\runtime\node.exe"
    exit /b 0
)
where node >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%I in ('where node 2^>nul') do (
        set "NODE_EXE=%%I"
        exit /b 0
    )
)
if exist "%ProgramFiles%\nodejs\node.exe" (
    set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
    exit /b 0
)
if exist "%ProgramFiles(x86)%\nodejs\node.exe" (
    set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
    exit /b 0
)
if exist "%LocalAppData%\Programs\nodejs\node.exe" (
    set "NODE_EXE=%LocalAppData%\Programs\nodejs\node.exe"
    exit /b 0
)
exit /b 0

:find_ffmpeg
set "FFMPEG_EXE="
if exist "%~dp0tools\vendor\ffmpeg.exe" (
    set "FFMPEG_EXE=%~dp0tools\vendor\ffmpeg.exe"
    exit /b 0
)
if exist "%LocalAppData%\XuperTV\runtime\ffmpeg.exe" (
    set "FFMPEG_EXE=%LocalAppData%\XuperTV\runtime\ffmpeg.exe"
    exit /b 0
)
if exist "C:\ffmpeg\bin\ffmpeg.exe" (
    set "FFMPEG_EXE=C:\ffmpeg\bin\ffmpeg.exe"
    exit /b 0
)
if exist "%LocalAppData%\Microsoft\WinGet\Links\ffmpeg.exe" (
    set "FFMPEG_EXE=%LocalAppData%\Microsoft\WinGet\Links\ffmpeg.exe"
    exit /b 0
)
where ffmpeg >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%I in ('where ffmpeg 2^>nul') do (
        set "FFMPEG_EXE=%%I"
        exit /b 0
    )
)
exit /b 0
