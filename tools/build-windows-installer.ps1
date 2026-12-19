<#
  Empaqueta Hydra TV para Windows en formato listo para compartir (Opcion B):
    1. dist\HydraTV-Chrome-Setup.zip  (solo INSTALAR-HYDRA-TV.bat visible + carpeta _app oculta)
    2. dist\Instalar-Hydra-TV.exe     (autoextraible nativo de Windows via iexpress.exe con icon\logo.ico)

  Uso en Windows:
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\build-windows-installer.ps1
#>
[CmdletBinding()]
param(
    [string]$Out = 'dist'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root $Out
if (-not (Test-Path -LiteralPath $outDir)) {
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
}

function Copy-FilteredTree([string]$src, [string]$dst, [string[]]$excludeNames = @(), [string[]]$excludeExts = @()) {
    if (-not (Test-Path -LiteralPath $src)) { return }
    if (-not (Test-Path -LiteralPath $dst)) {
        New-Item -ItemType Directory -Path $dst -Force | Out-Null
    }
    Get-ChildItem -LiteralPath $src -Force | ForEach-Object {
        $item = $_
        if ($excludeNames -contains $item.Name) { return }
        if ($item.PSIsContainer) {
            Copy-FilteredTree -src $item.FullName -dst (Join-Path $dst $item.Name) -excludeNames $excludeNames -excludeExts $excludeExts
        } else {
            if ($excludeExts -contains $item.Extension.ToLowerInvariant()) { return }
            Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $dst $item.Name) -Force
        }
    }
}

$stage = Join-Path ([System.IO.Path]::GetTempPath()) ('hydra-setup-' + [Guid]::NewGuid().ToString('N').Substring(0, 8))
$zipStage = Join-Path $stage 'zip'
$appPayload = Join-Path $zipStage '_app'
New-Item -ItemType Directory -Path $appPayload -Force | Out-Null

try {
    foreach ($fileName in @('ABRIR-HYDRA-CHROME.bat', 'package.json', 'version.json', 'metadata.json')) {
        $srcFile = Join-Path $root $fileName
        if (Test-Path -LiteralPath $srcFile) {
            Copy-Item -LiteralPath $srcFile -Destination (Join-Path $appPayload $fileName) -Force
        }
    }

    New-Item -ItemType Directory -Path (Join-Path $appPayload 'tools') -Force | Out-Null
    foreach ($toolFile in @('chrome-server.mjs', 'ensure-desktop-runtime.ps1', 'install-desktop-app.ps1', 'apply-desktop-update.ps1')) {
        $srcTool = Join-Path $root ("tools\" + $toolFile)
        if (Test-Path -LiteralPath $srcTool) {
            Copy-Item -LiteralPath $srcTool -Destination (Join-Path $appPayload ("tools\" + $toolFile)) -Force
        }
    }

    Copy-FilteredTree -src (Join-Path $root 'webos\fidelity') -dst (Join-Path $appPayload 'webos\fidelity') -excludeNames @('assets_bak') -excludeExts @('.md', '.bak')
    Copy-FilteredTree -src (Join-Path $root 'public\assets\aistudio') -dst (Join-Path $appPayload 'public\assets\aistudio')
    Copy-FilteredTree -src (Join-Path $root 'webos\services\com.webosflux.xuptertv.fidelity.service') -dst (Join-Path $appPayload 'webos\services\com.webosflux.xuptertv.fidelity.service') -excludeNames @('ffmpeg', 'node_modules') -excludeExts @('.md')
    Copy-FilteredTree -src (Join-Path $root 'icon') -dst (Join-Path $appPayload 'icon')

    $icoDir = Join-Path $appPayload 'icon'
    $logoIco = Join-Path $icoDir 'logo.ico'
    if (-not (Test-Path -LiteralPath $logoIco)) {
        $alt = Join-Path $icoDir 'Logotipo Hydra TV para Chrome.ico'
        if (Test-Path -LiteralPath $alt) {
            Copy-Item -LiteralPath $alt -Destination $logoIco -Force
        }
    }

    $rootBat = @'
@echo off
setlocal EnableExtensions
title Instalador de Hydra TV
color 0B
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0_app\tools\install-desktop-app.ps1" %*
if errorlevel 1 (
    echo.
    echo   [X] No se pudo completar la instalacion.
    pause
    exit /b 1
)
exit /b 0
'@
    [System.IO.File]::WriteAllText((Join-Path $zipStage 'INSTALAR-HYDRA-TV.bat'), $rootBat, (New-Object System.Text.UTF8Encoding($false)))

    Add-Type -AssemblyName System.IO.Compression.FileSystem

    $zipOut = Join-Path $outDir 'HydraTV-Chrome-Setup.zip'
    if (Test-Path -LiteralPath $zipOut) { Remove-Item -LiteralPath $zipOut -Force }
    [System.IO.Compression.ZipFile]::CreateFromDirectory(
        $zipStage,
        $zipOut,
        [System.IO.Compression.CompressionLevel]::Optimal,
        $false
    )

    $zipArchive = [System.IO.Compression.ZipFile]::OpenRead($zipOut)
    try {
        $entryCount = $zipArchive.Entries.Count
        $hasInstaller = $false
        foreach ($entry in $zipArchive.Entries) {
            if (($entry.FullName -replace '\\', '/') -eq '_app/tools/install-desktop-app.ps1') {
                $hasInstaller = $true
                break
            }
        }
    } finally {
        $zipArchive.Dispose()
    }
    if (-not $hasInstaller -or $entryCount -lt 10) {
        throw "El ZIP generado esta incompleto ($entryCount archivos). Verifica que existan webos\\fidelity y tools."
    }

    $zipSizeMb = [Math]::Round(((Get-Item -LiteralPath $zipOut).Length / 1MB), 2)
    $zipHash = (Get-FileHash -LiteralPath $zipOut -Algorithm SHA256).Hash
    Write-Host "  [OK] ZIP limpio generado: $zipOut ($zipSizeMb MB, $entryCount archivos)" -ForegroundColor Green
    Write-Host "  [OK] desktopSha256: $zipHash" -ForegroundColor Cyan

    # Si estamos en Windows y existe iexpress.exe, compilar un unico .EXE autoextraible
    $iexpress = Join-Path $env:SystemRoot 'System32\iexpress.exe'
    if (Test-Path -LiteralPath $iexpress) {
        $sfxStage = Join-Path $stage 'sfx'
        New-Item -ItemType Directory -Path $sfxStage -Force | Out-Null
        $payloadZip = Join-Path $sfxStage 'hydra-app.zip'
        [System.IO.Compression.ZipFile]::CreateFromDirectory(
            $appPayload,
            $payloadZip,
            [System.IO.Compression.CompressionLevel]::Optimal,
            $false
        )

        $sfxCmd = @'
@echo off
setlocal
set "TMP_EXT=%TEMP%\HydraTV-Extract-%RANDOM%"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Expand-Archive -LiteralPath '%~dp0hydra-app.zip' -DestinationPath '%TMP_EXT%' -Force; & '%TMP_EXT%\tools\install-desktop-app.ps1'; $rc = $LASTEXITCODE; Remove-Item -LiteralPath '%TMP_EXT%' -Recurse -Force -ErrorAction SilentlyContinue; exit $rc"
exit /b %ERRORLEVEL%
'@
        [System.IO.File]::WriteAllText((Join-Path $sfxStage 'setup.bat'), $sfxCmd, (New-Object System.Text.UTF8Encoding($false)))

        $exeOut = Join-Path $outDir 'Instalar-Hydra-TV.exe'
        if (Test-Path -LiteralPath $exeOut) { Remove-Item -LiteralPath $exeOut -Force }

        $sedPath = Join-Path $stage 'hydra-setup.sed'
        $sedContent = @"
[Version]
Class=IEXPRESS
SEDVersion=3
[Options]
PackagePurpose=InstallApp
ShowInstallProgramWindow=0
HideExtractAnimation=1
UseLongFileName=1
InsideCompressed=0
CAB_FixedSize=0
CAB_ResvCodeSigning=0
RebootMode=N
InstallPrompt=
DisplayLicense=
FinishMessage=
TargetName=$exeOut
FriendlyName=Instalador de Hydra TV
AppLaunched=cmd.exe /c setup.bat
PostInstallCmd=<None>
AdminQuietInstCmd=
UserQuietInstCmd=
SourceFiles=SourceFiles
[Strings]
FILE0="setup.bat"
FILE1="hydra-app.zip"
[SourceFiles]
SourceFiles0=$sfxStage
[SourceFiles0]
%FILE0%=
%FILE1%=
"@
        [System.IO.File]::WriteAllText($sedPath, $sedContent, [System.Text.Encoding]::ASCII)
        & $iexpress /N /Q $sedPath
        foreach ($junkPattern in @('~*.DDF', '~*.CAB', '~*.RPT')) {
            Get-ChildItem -LiteralPath $outDir -Filter $junkPattern -ErrorAction SilentlyContinue |
                Remove-Item -Force -ErrorAction SilentlyContinue
        }
        if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $exeOut)) {
            Write-Host "  [OK] Instalador EXE generado: $exeOut" -ForegroundColor Green
        } else {
            Write-Host '  [!] iexpress no genero el .exe; usa HydraTV-Chrome-Setup.zip.' -ForegroundColor Yellow
        }
    }
} finally {
    Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue
}
