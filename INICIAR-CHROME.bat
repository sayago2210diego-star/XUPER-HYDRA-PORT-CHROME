@echo off
setlocal EnableExtensions
title XuperTV - Servidor Local para Chrome
cd /d "%~dp0"

set "NODE_EXE=node"
where node >nul 2>&1
if errorlevel 1 (
    if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
)
if "%NODE_EXE%"=="node" (
    where node >nul 2>&1
    if errorlevel 1 if exist "%LocalAppData%\Programs\nodejs\node.exe" set "NODE_EXE=%LocalAppData%\Programs\nodejs\node.exe"
)

"%NODE_EXE%" -v >nul 2>&1
if errorlevel 1 (
    echo.
    echo   [X] No se encontro Node.js en el sistema.
    echo       Instala Node.js (https://nodejs.org) y vuelve a intentar.
    echo.
    pause
    exit /b 1
)

echo.
echo   ================================================================
echo      XuperTV - Modo Navegador Local (Chrome)
echo   ================================================================
echo.
echo   Iniciando servidor local y abriendo Chrome...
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
