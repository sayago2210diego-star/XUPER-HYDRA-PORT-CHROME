@echo off
setlocal EnableExtensions
title Instalador de Hydra TV
color 0B

set "SCRIPT_DIR=%~dp0"
set "INSTALL_PS=%SCRIPT_DIR%tools\install-desktop-app.ps1"
if not exist "%INSTALL_PS%" (
    if exist "%SCRIPT_DIR%install-desktop-app.ps1" (
        set "INSTALL_PS=%SCRIPT_DIR%install-desktop-app.ps1"
    )
)

if not exist "%INSTALL_PS%" (
    echo.
    echo   [X] No se encontro tools\install-desktop-app.ps1 junto a este instalador.
    echo.
    pause
    exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "%INSTALL_PS%" %*
set "RC=%ERRORLEVEL%"

if not "%RC%"=="0" (
    echo.
    echo   [X] La instalacion no pudo completarse (codigo %RC%^).
    echo.
    pause
    exit /b %RC%
)

timeout /t 2 >nul
exit /b 0
