<#
  Actualizador externo desacoplado de Hydra TV for Chrome (Windows).
  Se ejecuta desde %TEMP% fuera de la carpeta instalada para poder cerrar el
  servidor Node anterior, descomprimir el ZIP descargado desde GitHub,
  ejecutar install-desktop-app.ps1, limpiar los temporales y relanzar la app.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ZipPath,
    [Parameter(Mandatory = $true)]
    [string]$InstallDir,
    [Parameter(Mandatory = $true)]
    [string]$WorkDir,
    [int]$ServerPid = 0,
    [int]$ServerPort = 8920
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

Add-Type -AssemblyName System.IO.Compression.FileSystem

$logDir = Join-Path $env:TEMP 'xuper-local'
if (-not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
}
$logFile = Join-Path $logDir 'last-update.log'

function Write-UpdateLog([string]$msg) {
    try {
        $line = "[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg
        Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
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

Set-Content -LiteralPath $logFile -Value ("Iniciando actualizacion hacia: " + $InstallDir) -Encoding UTF8

$reopenDedicatedWindow = $false
$updatedOk = $false

try {
    # Dar tiempo a que el servidor termine de responder el estado al navegador
    Start-Sleep -Milliseconds 1200

    Write-UpdateLog "Deteniendo servidor Node anterior (PID=$ServerPid, dir=$InstallDir)..."
    if ($ServerPid -gt 0) {
        try {
            Stop-Process -Id $ServerPid -Force -ErrorAction SilentlyContinue
        } catch {}
    }

    try {
        Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction SilentlyContinue |
            Where-Object {
                $_.CommandLine -and (
                    $_.CommandLine -like "*chrome-server.mjs*" -and
                    ($_.CommandLine -like "*$InstallDir*" -or $_.ProcessId -eq $ServerPid)
                )
            } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    } catch {}

    # Cerrar unicamente ventanas dedicadas (--app=http://127.0.0.1:<port>) si existieran;
    # nunca cerrar ventanas normales del navegador con pestañas del usuario.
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

    Start-Sleep -Milliseconds 600
    if ($ServerPid -gt 0) {
        for ($w = 0; $w -lt 20; $w++) {
            $still = Get-Process -Id $ServerPid -ErrorAction SilentlyContinue
            if (-not $still) { break }
            Start-Sleep -Milliseconds 250
        }
    }
    if ($ServerPort -gt 0) {
        for ($p = 0; $p -lt 16; $p++) {
            $inUse = $false
            try {
                $client = New-Object System.Net.Sockets.TcpClient
                $iar = $client.BeginConnect('127.0.0.1', $ServerPort, $null, $null)
                $ok = $iar.AsyncWaitHandle.WaitOne(150, $false)
                if ($ok -and $client.Connected) { $inUse = $true }
                $client.Close()
            } catch {}
            if (-not $inUse) { break }
            Start-Sleep -Milliseconds 250
        }
    }

    if (-not (Test-Path -LiteralPath $ZipPath)) {
        throw "No se encontro el archivo ZIP descargado en: $ZipPath"
    }

    $extractDir = Join-Path $WorkDir 'extracted'
    if (Test-Path -LiteralPath $extractDir) {
        Remove-Item -LiteralPath $extractDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    New-Item -ItemType Directory -Path $extractDir -Force | Out-Null

    Write-UpdateLog "Descomprimiendo ZIP..."
    [System.IO.Compression.ZipFile]::ExtractToDirectory($ZipPath, $extractDir)

    $installerScript = Find-ExtractedInstaller -extractRoot $extractDir
    if (-not $installerScript) {
        throw 'El paquete descargado no contiene tools\install-desktop-app.ps1.'
    }

    Write-UpdateLog "Ejecutando instalador: $installerScript"
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installerScript -TargetDir $InstallDir -NoLaunch -Quiet
    if ($LASTEXITCODE -ne 0) {
        throw "El instalador finalizo con codigo $LASTEXITCODE."
    }

    $updatedOk = $true
    Write-UpdateLog 'Instalacion completada con exito.'
} catch {
    Write-UpdateLog ("ERROR: " + $_.Exception.Message)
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
            Write-UpdateLog ("Error relanzando servidor: " + $_.Exception.Message)
        }
    }

    # Programar eliminacion completa de WorkDir (incluido este script temporal) tras salir
    if ($WorkDir -and $WorkDir.StartsWith([System.IO.Path]::GetTempPath(), [System.StringComparison]::OrdinalIgnoreCase)) {
        try {
            Start-Process -FilePath 'cmd.exe' -ArgumentList @('/c', "ping 127.0.0.1 -n 3 >nul & rmdir /s /q `"$WorkDir`"") -WindowStyle Hidden
        } catch {}
    }
}

if (-not $updatedOk) {
    exit 1
}
exit 0
