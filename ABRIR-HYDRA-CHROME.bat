@echo off
setlocal EnableExtensions
title XuperTV - Chrome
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

where node >nul 2>&1
if errorlevel 1 (
    echo.
    echo   [X] No se encontro Node.js en el PATH.
    echo       Instala Node.js y vuelve a abrir este archivo.
    echo.
    pause
    exit /b 1
)

pushd "%PROJECT_ROOT%"
echo Iniciando Hydra Xuper TV en Chrome...
echo Mantén esta ventana abierta mientras uses la app. Ctrl+C para salir.
echo.
node "%PROJECT_ROOT%tools\chrome-server.mjs" --open
set "RC=%ERRORLEVEL%"
popd

if not "%RC%"=="0" (
    echo.
    echo   [X] El servidor termino con codigo %RC%.
    pause
)
exit /b %RC%
