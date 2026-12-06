@echo off
setlocal EnableExtensions
title Hydra Launcher - Chrome / Edge
color 0B

set "PROJECT_ROOT=%~dp0"
if not exist "%PROJECT_ROOT%tools\chrome-server.mjs" (
    set "PROJECT_ROOT=C:\VSCode\XUPER-HYDRA-PORT-WEBOS-main\"
)

if not exist "%PROJECT_ROOT%tools\chrome-server.mjs" (
    echo.
    echo   [X] No encuentro tools\chrome-server.mjs.
    echo       Deja este archivo en la carpeta del proyecto o actualiza PROJECT_ROOT.
    echo.
    pause
    exit /b 1
)

pushd "%PROJECT_ROOT%"
call :find_node
call :find_ffmpeg

if "%NODE_EXE%"=="" goto :bootstrap
if "%FFMPEG_EXE%"=="" goto :bootstrap
goto :launch

:bootstrap
echo Preparando Node.js y FFmpeg portables (solo la primera vez)...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%PROJECT_ROOT%tools\ensure-desktop-runtime.ps1"
if errorlevel 1 (
    echo.
    echo   [X] No se pudo preparar Node.js portable automaticamente.
    echo       Revisa tu conexion a internet o instala Node.js desde https://nodejs.org
    echo.
    popd
    pause
    exit /b 1
)
call :find_node
if "%NODE_EXE%"=="" (
    echo.
    echo   [X] No se encontro node.exe despues de la descarga.
    popd
    pause
    exit /b 1
)

:launch
echo Iniciando Hydra Launcher en navegador (Chrome / Microsoft Edge)...
echo Manten esta ventana abierta mientras uses la app. Ctrl+C para salir.
echo.
"%NODE_EXE%" "%PROJECT_ROOT%tools\chrome-server.mjs" --open %*
set "RC=%ERRORLEVEL%"
popd

if not "%RC%"=="0" (
    echo.
    echo   [X] El servidor termino con codigo %RC%.
    pause
)
exit /b %RC%

:find_node
set "NODE_EXE="
if exist "%PROJECT_ROOT%tools\vendor\node.exe" (
    set "NODE_EXE=%PROJECT_ROOT%tools\vendor\node.exe"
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
if exist "%PROJECT_ROOT%tools\vendor\ffmpeg.exe" (
    set "FFMPEG_EXE=%PROJECT_ROOT%tools\vendor\ffmpeg.exe"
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
