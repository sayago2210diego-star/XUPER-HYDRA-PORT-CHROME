<#
  Actualizador externo desacoplado de Hydra TV for Chrome (Windows).
  Se ejecuta desde %TEMP% fuera de la carpeta instalada para poder cerrar el
  servidor Node anterior, descomprimir el ZIP descargado desde GitHub,
  ejecutar install-desktop-app.ps1 en el mismo proceso, verificar la copia,
  limpiar los temporales y relanzar la app.
#>
[CmdletBinding()]
param(
    [string]$ConfigPath = '',
    [string]$ZipPath = '',
    [string]$InstallDir = '',
    [string]$WorkDir = '',
    [int]$ServerPid = 0,
    [int]$ServerPort = 8920,
    [string]$TargetVersion = '',
    [string]$StartedFlag = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

Add-Type -AssemblyName System.IO.Compression.FileSystem

if ($ConfigPath -and (Test-Path -LiteralPath $ConfigPath)) {
    $cfgRaw = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8
    $cfg = $cfgRaw | ConvertFrom-Json
    if ($cfg.zipPath) { $ZipPath = [string]$cfg.zipPath }
    if ($cfg.installDir) { $InstallDir = [string]$cfg.installDir }
    if ($cfg.workDir) { $WorkDir = [string]$cfg.workDir }
    if ($cfg.serverPid) { $ServerPid = [int]$cfg.serverPid }
    if ($cfg.serverPort) { $ServerPort = [int]$cfg.serverPort }
    if ($cfg.targetVersion) { $TargetVersion = [string]$cfg.targetVersion }
    if ($cfg.startedFlag) { $StartedFlag = [string]$cfg.startedFlag }
}

if (-not $ZipPath -or -not $InstallDir -or -not $WorkDir) {
    Write-Host '[X] Parametros incompletos para el actualizador.' -ForegroundColor Red
    exit 1
}

# Confirmar inmediatamente al servidor Node que este proceso ya arranco de forma independiente.
if ($StartedFlag) {
    try {
        [System.IO.File]::WriteAllText($StartedFlag, [string]$PID, (New-Object System.Text.UTF8Encoding($false)))
    } catch {}
}

$logDir = Join-Path $env:TEMP 'xuper-local'
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$logFile = Join-Path $logDir 'last-update.log'

function Write-UpdateLog([string]$msg, [string]$color = 'Cyan') {
    $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
    try {
        Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
    } catch {}
    try {
        Write-Host $msg -ForegroundColor $color
    } catch {}
}

function Find-ExtractedInstaller([string]$extractRoot) {
    $candidates = @(
        (Join-Path $extractRoot '_app\tools\install-desktop-app.ps1'),
        (Join-Path $extractRoot 'tools\install-desktop-app.ps1')
    )
    foreach ($c in $candidates) {
        if (Test-Path -LiteralPath $c) { return $c }
    }
    $found = Get-ChildItem -LiteralPath $extractRoot -Filter 'install-desktop-app.ps1' -File -Recurse -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if ($found) { return $found.FullName }
    return $null
}

Set-Content -LiteralPath $logFile -Value ("Iniciando actualizacion hacia: " + $InstallDir + " (objetivo: " + $TargetVersion + ")") -Encoding UTF8
Write-UpdateLog '=== Actualizando Hydra TV for Chrome ===' 'Cyan'

$reopenDedicatedWindow = $false
$updatedOk = $false

try {
    # Cambiar directorio actual fuera de $InstallDir para no bloquear archivos
    try { Set-Location -LiteralPath $WorkDir } catch {}

    # Dar tiempo a que el servidor termine de responder el estado al navegador y cierre limpio
    Start-Sleep -Milliseconds 1300

    Write-UpdateLog "Deteniendo servidor Node anterior (PID=$ServerPid, puerto=$ServerPort)..."
    if ($ServerPid -gt 0) {
        try {
            Stop-Process -Id $ServerPid -Force -ErrorAction SilentlyContinue
        } catch {}
    }

    $installEscaped = $InstallDir.TrimEnd('\')
    try {
        Get-CimInstance Win32_Process -Filter "Name = 'node.exe' OR Name = 'ffmpeg.exe'" -ErrorAction SilentlyContinue |
            Where-Object {
                $_.CommandLine -and (
                    $_.CommandLine -like "*$installEscaped*" -or
                    ($_.Name -eq 'node.exe' -and $_.CommandLine -like "*chrome-server.mjs*" -and $_.ProcessId -eq $ServerPid)
                )
            } |
            ForEach-Object {
                Write-UpdateLog "  Cerrando proceso residual: $($_.Name) (PID=$($_.ProcessId))" 'DarkGray'
                Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
            }
    } catch {}

    # Cerrar unicamente ventanas dedicadas (--app=http://127.0.0.1:<port>) si existieran;
    # nunca cerrar ventanas normales del navegador con pestanas del usuario.
    if ($ServerPort -gt 0) {
        try {
            $appPattern = "*--app=http://127.0.0.1:$ServerPort*"
            $appBrowsers = Get-CimInstance Win32_Process -Filter "Name = 'chrome.exe' OR Name = 'msedge.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -and $_.CommandLine -like $appPattern }
            foreach ($proc in $appBrowsers) {
                $reopenDedicatedWindow = $true
                Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
            }
        } catch {}
    }

    if ($ServerPid -gt 0) {
        for ($w = 0; $w -lt 24; $w++) {
            $still = Get-Process -Id $ServerPid -ErrorAction SilentlyContinue
            if (-not $still) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    if ($ServerPort -gt 0) {
        for ($p = 0; $p -lt 20; $p++) {
            $inUse = $false
            $client = $null
            try {
                $client = New-Object System.Net.Sockets.TcpClient
                $iar = $client.BeginConnect('127.0.0.1', $ServerPort, $null, $null)
                $ok = $iar.AsyncWaitHandle.WaitOne(150, $false)
                if ($ok -and $client.Connected) {
                    $inUse = $true
                    try { $client.EndConnect($iar) } catch {}
                }
            } catch {} finally {
                if ($client) { try { $client.Close() } catch {} }
            }
            if (-not $inUse) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    Start-Sleep -Milliseconds 400

    if (-not (Test-Path -LiteralPath $ZipPath)) {
        throw "No se encontro el archivo ZIP descargado en: $ZipPath"
    }

    $extractDir = Join-Path $WorkDir 'extracted'
    if (Test-Path -LiteralPath $extractDir) {
        Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

    Write-UpdateLog 'Descomprimiendo paquete de actualizacion...'
    try {
        [System.IO.Compression.ZipFile]::ExtractToDirectory($ZipPath, $extractDir)
    } catch {
        Write-UpdateLog ("Reintentando extraccion con Expand-Archive (" + $_.Exception.Message + ")...") 'Yellow'
        Expand-Archive -LiteralPath $ZipPath -DestinationPath $extractDir -Force
    }

    $installerScript = Find-ExtractedInstaller -extractRoot $extractDir
    if (-not $installerScript) {
        throw 'El paquete descargado no contiene tools\install-desktop-app.ps1.'
    }

    Write-UpdateLog "Instalando archivos desde: $installerScript"
    & $installerScript -TargetDir $InstallDir -NoLaunch -Quiet
    $instExit = $LASTEXITCODE
    if ($null -ne $instExit -and $instExit -ne 0) {
        throw "El instalador finalizo con codigo $instExit."
    }

    # Verificacion real de archivos instalados
    $verifyServer = Join-Path $InstallDir 'tools\chrome-server.mjs'
    $verifyApp = Join-Path $InstallDir 'webos\fidelity\js\app.js'
    $verifyVer = Join-Path $InstallDir 'version.json'
    if (-not (Test-Path -LiteralPath $verifyServer) -or -not (Test-Path -LiteralPath $verifyApp)) {
        throw 'La instalacion termino pero faltan archivos esenciales en la carpeta destino.'
    }
    $installedVersion = ''
    if (Test-Path -LiteralPath $verifyVer) {
        try {
            $vJson = Get-Content -LiteralPath $verifyVer -Raw -Encoding UTF8 | ConvertFrom-Json
            $installedVersion = [string]$vJson.version
        } catch {}
    }
    if ($TargetVersion -and $installedVersion -and ($installedVersion -ne $TargetVersion)) {
        Write-UpdateLog "Advertencia: version instalada ($installedVersion) distinta de la esperada ($TargetVersion)." 'Yellow'
    } else {
        Write-UpdateLog "Version instalada verificada: v$installedVersion" 'Green'
    }

    $updatedOk = $true
    Write-UpdateLog 'Instalacion completada con exito.' 'Green'
} catch {
    $errMsg = $_.Exception.Message
    Write-UpdateLog ("ERROR: " + $errMsg) 'Red'
    try {
        $destErrLog = Join-Path $InstallDir 'last-update-error.log'
        Copy-Item -LiteralPath $logFile -Destination $destErrLog -Force -ErrorAction SilentlyContinue
    } catch {}
} finally {
    # Limpiar archivos descargados y extraidos
    try {
        if ($ZipPath -and (Test-Path -LiteralPath $ZipPath)) {
            Remove-Item -LiteralPath $ZipPath -Force -ErrorAction SilentlyContinue
        }
        $extractDirCleanup = Join-Path $WorkDir 'extracted'
        if (Test-Path -LiteralPath $extractDirCleanup) {
            Remove-Item -LiteralPath $extractDirCleanup -Recurse -Force -ErrorAction SilentlyContinue
        }
    } catch {}

    # Relanzar el servidor local en el puerto anterior (sin abrir pestaña duplicada si la actual espera recargar)
    $launchBat = Join-Path $InstallDir 'ABRIR-HYDRA-CHROME.bat'
    if (Test-Path -LiteralPath $launchBat) {
        $launchArgs = @()
        if ($ServerPort -gt 0 -and $ServerPort -ne 8920) {
            $launchArgs += [string]$ServerPort
        }
        if (-not $reopenDedicatedWindow) {
            $launchArgs += '--no-open'
        } else {
            $launchArgs += '--app'
        }
        try {
            Write-UpdateLog ("Relanzando servidor: $launchBat " + ($launchArgs -join ' '))
            if ($launchArgs.Count -gt 0) {
                Start-Process -FilePath $launchBat -ArgumentList $launchArgs -WorkingDirectory $InstallDir -WindowStyle Minimized
            } else {
                Start-Process -FilePath $launchBat -WorkingDirectory $InstallDir -WindowStyle Minimized
            }
        } catch {
            Write-UpdateLog ("Error relanzando servidor: " + $_.Exception.Message) 'Red'
        }
    } else {
        Write-UpdateLog "No se encontro $launchBat para relanzar el servidor." 'Red'
    }

    # Programar eliminacion completa de WorkDir tras salir si todo salio bien
    if ($updatedOk -and $WorkDir -and $WorkDir.StartsWith([System.IO.Path]::GetTempPath(), [System.StringComparison]::OrdinalIgnoreCase)) {
        try {
            $cleanCmd = "ping 127.0.0.1 -n 6 >nul & rmdir /s /q `"$WorkDir`""
            Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', $cleanCmd) -WindowStyle Hidden
        } catch {}
    }
}

if (-not $updatedOk) {
    exit 1
}
exit 0
