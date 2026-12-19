<#
  Instala Hydra TV para Chrome/Edge en %LocalAppData%\HydraTV, ocultando
  la estructura del proyecto al usuario final, prepara Node.js y FFmpeg,
  crea el acceso directo en Escritorio y Menu Inicio con el icono icon\logo.ico
  (o fallback al .ico disponible) y abre la aplicacion.
#>
[CmdletBinding()]
param(
    [string]$TargetDir = '',
    [switch]$NoLaunch,
    [switch]$Quiet
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Step([string]$msg, [string]$color = 'Cyan') {
    if (-not $Quiet) {
        Write-Host $msg -ForegroundColor $color
    }
}

$rootDir = Split-Path -Parent $PSScriptRoot
if (-not (Test-Path -LiteralPath (Join-Path $rootDir 'tools\chrome-server.mjs'))) {
    if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'tools\chrome-server.mjs')) {
        $rootDir = $PSScriptRoot
    } elseif (Test-Path -LiteralPath (Join-Path $rootDir '_app\tools\chrome-server.mjs')) {
        $rootDir = Join-Path $rootDir '_app'
    } else {
        throw "No se encontraron los archivos de Hydra TV junto al instalador."
    }
}

$baseAppData = $env:LocalAppData
if (-not $baseAppData -and -not $TargetDir) {
    throw "No se pudo determinar la carpeta LocalAppData del usuario."
}

$installDir = if ($TargetDir) { $TargetDir } else { Join-Path $baseAppData 'HydraTV' }
$installParent = Split-Path -Parent $installDir
if ($installParent -and -not (Test-Path -LiteralPath $installParent)) {
    New-Item -ItemType Directory -Path $installParent -Force | Out-Null
}
if (-not (Test-Path -LiteralPath $installDir)) {
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
}

Write-Step ''
Write-Step '  ================================================================' 'Cyan'
Write-Step '     Instalando Hydra TV para Chrome / Edge...' 'Cyan'
Write-Step '  ================================================================' 'Cyan'
Write-Step ''

# Detener una instancia previa si estaba corriendo desde %LocalAppData%\HydraTV
try {
    $installClean = $installDir.TrimEnd('\')
    Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'ffmpeg.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -and $_.CommandLine -like "*$installClean*" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
} catch {}

function Copy-FileWithRetry([string]$srcFile, [string]$dstFile) {
    $attempts = 4
    for ($i = 1; $i -le $attempts; $i++) {
        try {
            if (Test-Path -LiteralPath $dstFile) {
                $existing = Get-Item -LiteralPath $dstFile -Force -ErrorAction SilentlyContinue
                if ($existing -and ($existing.Attributes -band [System.IO.FileAttributes]::ReadOnly)) {
                    $existing.Attributes = $existing.Attributes -bxor [System.IO.FileAttributes]::ReadOnly
                }
            }
            Copy-Item -LiteralPath $srcFile -Destination $dstFile -Force
            return
        } catch {
            if ($i -eq $attempts) { throw }
            Start-Sleep -Milliseconds (300 * $i)
        }
    }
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
            Copy-FileWithRetry -srcFile $item.FullName -dstFile (Join-Path $dst $item.Name)
        }
    }
}

Write-Step '  [1/4] Copiando archivos de la aplicacion...' 'Yellow'

# Archivos raiz esenciales
foreach ($fileName in @('ABRIR-HYDRA-CHROME.bat', 'package.json', 'version.json', 'metadata.json')) {
    $srcFile = Join-Path $rootDir $fileName
    if (Test-Path -LiteralPath $srcFile) {
        Copy-FileWithRetry -srcFile $srcFile -dstFile (Join-Path $installDir $fileName)
    }
}

# Herramientas de arranque en navegador
$dstTools = Join-Path $installDir 'tools'
New-Item -ItemType Directory -Path $dstTools -Force | Out-Null
foreach ($toolFile in @('chrome-server.mjs', 'ensure-desktop-runtime.ps1', 'install-desktop-app.ps1', 'apply-desktop-update.ps1')) {
    $srcTool = Join-Path $rootDir ("tools\" + $toolFile)
    if (Test-Path -LiteralPath $srcTool) {
        Copy-FileWithRetry -srcFile $srcTool -dstFile (Join-Path $dstTools $toolFile)
    }
}
$srcVendor = Join-Path $rootDir 'tools\vendor'
if (Test-Path -LiteralPath $srcVendor) {
    Copy-FilteredTree -src $srcVendor -dst (Join-Path $dstTools 'vendor')
}

# Interfaz web y logo
Copy-FilteredTree `
    -src (Join-Path $rootDir 'webos\fidelity') `
    -dst (Join-Path $installDir 'webos\fidelity') `
    -excludeNames @('assets_bak') `
    -excludeExts @('.md', '.bak')

Copy-FilteredTree `
    -src (Join-Path $rootDir 'public\assets\aistudio') `
    -dst (Join-Path $installDir 'public\assets\aistudio')

# Modulos del servicio local (sin el binario ffmpeg Linux de webOS)
Copy-FilteredTree `
    -src (Join-Path $rootDir 'webos\services\com.webosflux.xuptertv.fidelity.service') `
    -dst (Join-Path $installDir 'webos\services\com.webosflux.xuptertv.fidelity.service') `
    -excludeNames @('ffmpeg', 'node_modules') `
    -excludeExts @('.md')

# Iconos
Copy-FilteredTree `
    -src (Join-Path $rootDir 'icon') `
    -dst (Join-Path $installDir 'icon')

# Preparar Node.js y FFmpeg portables si hacen falta
Write-Step '  [2/4] Verificando Node.js y FFmpeg portables...' 'Yellow'
$runtimeScript = Join-Path $installDir 'tools\ensure-desktop-runtime.ps1'
try {
    & $runtimeScript
    $rtCode = $LASTEXITCODE
    if ($null -ne $rtCode -and $rtCode -ne 0) {
        throw "ensure-desktop-runtime.ps1 devolvio codigo $rtCode"
    }
} catch {
    $hasLocalNode = (Test-Path -LiteralPath (Join-Path $installDir 'tools\vendor\node.exe')) -or
                    (Test-Path -LiteralPath (Join-Path $env:LocalAppData 'XuperTV\runtime\node.exe')) -or
                    (Get-Command node.exe -ErrorAction SilentlyContinue)
    if (-not $hasLocalNode) {
        throw 'No se pudo preparar Node.js portable automaticamente.'
    }
    Write-Step ('  [!] Aviso en verificacion de runtime (Node.js ya existe): ' + $_.Exception.Message) 'Yellow'
}

# Resolver el icono prioritariamente como icon\logo.ico
$iconDir = Join-Path $installDir 'icon'
$iconPath = Join-Path $iconDir 'logo.ico'
if (-not (Test-Path -LiteralPath $iconPath)) {
    $altIcon = Join-Path $iconDir 'Logotipo Hydra TV para Chrome.ico'
    if (Test-Path -LiteralPath $altIcon) {
        Copy-Item -LiteralPath $altIcon -Destination $iconPath -Force
    } else {
        $anyIco = Get-ChildItem -LiteralPath $iconDir -Filter '*.ico' -File -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($anyIco) {
            Copy-Item -LiteralPath $anyIco.FullName -Destination $iconPath -Force
        } else {
            $iconPath = ''
        }
    }
}

# Crear script desinstalador limpio dentro de %LocalAppData%\HydraTV
$uninstallBat = @'
@echo off
setlocal
title Desinstalar Hydra TV
echo.
echo   Cerrando Hydra TV y eliminando accesos directos...
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name = 'node.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*HydraTV*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
del /q "%USERPROFILE%\Desktop\Hydra TV.lnk" 2>nul
for /f "usebackq delims=" %%D in (`powershell -NoProfile -Command "[Environment]::GetFolderPath('Desktop')"`) do del /q "%%D\Hydra TV.lnk" 2>nul
del /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Hydra TV.lnk" 2>nul
del /q "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Desinstalar Hydra TV.lnk" 2>nul
echo   Eliminando archivos de %LocalAppData%\HydraTV...
start "" /b cmd /c "ping 127.0.0.1 -n 2 >nul & rmdir /s /q \"%LocalAppData%\HydraTV\""
echo   Listo.
timeout /t 2 >nul
exit /b 0
'@
[System.IO.File]::WriteAllText((Join-Path $installDir 'Desinstalar-Hydra-TV.bat'), $uninstallBat, (New-Object System.Text.UTF8Encoding($false)))

# Crear accesos directos en Escritorio y Menu Inicio con el icono asignado
Write-Step '  [3/4] Creando acceso directo con icono en el Escritorio...' 'Yellow'
$targetBat = Join-Path $installDir 'ABRIR-HYDRA-CHROME.bat'
$desktopDir = [Environment]::GetFolderPath('Desktop')
$startMenuDir = Join-Path $env:AppData 'Microsoft\Windows\Start Menu\Programs'
if (-not (Test-Path -LiteralPath $startMenuDir)) {
    New-Item -ItemType Directory -Path $startMenuDir -Force | Out-Null
}

$wsh = New-Object -ComObject WScript.Shell
foreach ($lnkPath in @(
    (Join-Path $desktopDir 'Hydra TV.lnk'),
    (Join-Path $startMenuDir 'Hydra TV.lnk')
)) {
    $sc = $wsh.CreateShortcut($lnkPath)
    $sc.TargetPath = $targetBat
    $sc.Arguments = ''
    $sc.WorkingDirectory = $installDir
    $sc.WindowStyle = 7
    $sc.Description = 'Hydra TV'
    if ($iconPath -and (Test-Path -LiteralPath $iconPath)) {
        $sc.IconLocation = "$iconPath,0"
    }
    $sc.Save()
}

$uninstSc = $wsh.CreateShortcut((Join-Path $startMenuDir 'Desinstalar Hydra TV.lnk'))
$uninstSc.TargetPath = Join-Path $installDir 'Desinstalar-Hydra-TV.bat'
$uninstSc.WorkingDirectory = $installDir
$uninstSc.Description = 'Desinstalar Hydra TV'
$uninstSc.Save()

Write-Step '  [OK] Hydra TV instalada correctamente.' 'Green'
Write-Step "       Acceso directo creado en: $desktopDir\Hydra TV.lnk" 'Green'

if (-not $NoLaunch) {
    Write-Step '  [4/4] Abriendo Hydra TV en Chrome / Edge...' 'Yellow'
    Start-Process -FilePath $targetBat -WorkingDirectory $installDir -WindowStyle Minimized
}

Write-Step ''
exit 0
