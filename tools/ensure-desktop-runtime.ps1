# Ensures portable Node.js and FFmpeg (for Modo Fluido) are available on Windows
# without requiring the user to install Node.js, Python, or FFmpeg manually.
# Compatible with Windows PowerShell 5.1 (built into Windows 10/11) and PowerShell 7+.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 -bor [Net.SecurityProtocolType]::Tls13
} catch {
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    } catch {}
}

Add-Type -AssemblyName System.IO.Compression.FileSystem

$rootDir = Split-Path -Parent $PSScriptRoot
$vendorDir = Join-Path $rootDir 'tools\vendor'
$baseAppData = $env:LocalAppData
if (-not $baseAppData) { $baseAppData = $env:TEMP }
$runtimeDir = Join-Path $baseAppData 'XuperTV\runtime'
if (-not (Test-Path -LiteralPath $runtimeDir)) {
    New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
}

function Get-WinArch {
    $arch = $env:PROCESSOR_ARCHITECTURE
    if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
    switch -Regex ($arch) {
        'ARM64' { return 'arm64' }
        'AMD64|x86_64' { return 'x64' }
        default { return 'x86' }
    }
}

function Test-ExeWorks([string]$exePath, [string]$arg) {
    if (-not $exePath -or -not (Test-Path -LiteralPath $exePath)) { return $false }
    try {
        $null = & $exePath $arg 2>$null
        return ($LASTEXITCODE -eq 0)
    } catch {
        return $false
    }
}

function Find-ExistingNode {
    $candidates = @(
        (Join-Path $vendorDir 'node.exe'),
        (Join-Path $runtimeDir 'node.exe')
    )
    if ($env:ProgramFiles) {
        $candidates += (Join-Path $env:ProgramFiles 'nodejs\node.exe')
    }
    if (${env:ProgramFiles(x86)}) {
        $candidates += (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe')
    }
    if ($env:LocalAppData) {
        $candidates += (Join-Path $env:LocalAppData 'Programs\nodejs\node.exe')
    }
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { $candidates += $cmd.Source }

    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return $c }
    }
    return $null
}

function Find-ExistingFfmpeg {
    $candidates = @(
        (Join-Path $vendorDir 'ffmpeg.exe'),
        (Join-Path $runtimeDir 'ffmpeg.exe'),
        'C:\ffmpeg\bin\ffmpeg.exe'
    )
    if ($env:LocalAppData) {
        $candidates += (Join-Path $env:LocalAppData 'Microsoft\WinGet\Links\ffmpeg.exe')
    }
    $cmd = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
    if ($cmd -and $cmd.Source) { $candidates += $cmd.Source }

    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { return $c }
    }
    return $null
}

function Extract-SingleEntryFromZip([string]$zipPath, [string]$entryPattern, [string]$destPath) {
    $zip = [System.IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        $entry = $zip.Entries | Where-Object { $_.FullName -match $entryPattern -and $_.Length -gt 0 } | Select-Object -First 1
        if (-not $entry) {
            throw "No se encontro el binario esperado ($entryPattern) dentro de $zipPath"
        }
        $tmpDest = $destPath + '.tmp'
        [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $tmpDest, $true)
        Move-Item -LiteralPath $tmpDest -Destination $destPath -Force
    } finally {
        $zip.Dispose()
    }
}

function Download-File([string]$url, [string]$destPath) {
    $tmp = $destPath + '.part'
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing -TimeoutSec 180
    Move-Item -LiteralPath $tmp -Destination $destPath -Force
}

function Ensure-Node {
    $existing = Find-ExistingNode
    if ($existing) { return $existing }

    $arch = Get-WinArch
    $version = 'v22.14.0'
    try {
        Write-Host '  [*] Consultando ultima version LTS de Node.js...' -ForegroundColor Cyan
        $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing -TimeoutSec 15
        $lts = $index | Where-Object { $_.lts -and ($_.files -contains "win-$arch-zip") } | Select-Object -First 1
        if ($lts -and $lts.version) { $version = $lts.version }
    } catch {
        Write-Host "  [!] No se pudo consultar nodejs.org/dist/index.json, usando $version." -ForegroundColor Yellow
    }

    $zipUrl = "https://nodejs.org/dist/$version/node-$version-win-$arch.zip"
    $zipPath = Join-Path $env:TEMP ("xuper-node-$version-$arch.zip")
    $destNode = Join-Path $runtimeDir 'node.exe'

    Write-Host "  [*] Descargando Node.js portable ($version, $arch) - solo la primera vez..." -ForegroundColor Cyan
    try {
        Download-File -url $zipUrl -destPath $zipPath
        Write-Host '  [*] Extrayendo node.exe...' -ForegroundColor Cyan
        Extract-SingleEntryFromZip -zipPath $zipPath -entryPattern '(^|/)node\.exe$' -destPath $destNode
        if (-not (Test-ExeWorks $destNode '-v')) {
            throw 'node.exe descargado no se pudo ejecutar correctamente.'
        }
        Write-Host "  [OK] Node.js listo en: $destNode" -ForegroundColor Green
        return $destNode
    } finally {
        Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    }
}

function Ensure-Ffmpeg {
    $existing = Find-ExistingFfmpeg
    if ($existing) { return $existing }

    $arch = Get-WinArch
    if ($arch -eq 'x86') {
        Write-Host '  [!] Windows de 32 bits: no hay build portable estatico de FFmpeg; se usara Modo Normal + hls.js.' -ForegroundColor Yellow
        return $null
    }

    $destFfmpeg = Join-Path $runtimeDir 'ffmpeg.exe'
    $zipPath = Join-Path $env:TEMP 'xuper-ffmpeg-win.zip'
    $urls = @(
        'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
        'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip'
    )
    if ($arch -eq 'arm64') {
        $urls = @(
            'https://github.com/BtbN/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-winarm64-gpl.zip'
        )
    }

    foreach ($url in $urls) {
        try {
            Write-Host '  [*] Descargando FFmpeg portable para Modo Fluido - solo la primera vez...' -ForegroundColor Cyan
            Download-File -url $url -destPath $zipPath
            Write-Host '  [*] Extrayendo ffmpeg.exe...' -ForegroundColor Cyan
            Extract-SingleEntryFromZip -zipPath $zipPath -entryPattern '(^|/)bin/ffmpeg\.exe$' -destPath $destFfmpeg
            if (Test-ExeWorks $destFfmpeg '-version') {
                Write-Host "  [OK] FFmpeg (Modo Fluido) listo en: $destFfmpeg" -ForegroundColor Green
                return $destFfmpeg
            }
        } catch {
            Write-Host "  [!] Fallo descarga desde espejo ($($_.Exception.Message))." -ForegroundColor Yellow
        } finally {
            Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
        }
    }

    Write-Host '  [!] No se pudo descargar FFmpeg; la app abrira igual en Modo Normal + hls.js.' -ForegroundColor Yellow
    return $null
}

$nodePath = Ensure-Node
$null = Ensure-Ffmpeg

if (-not $nodePath) {
    exit 1
}
exit 0
