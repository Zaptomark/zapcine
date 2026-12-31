<#
.SYNOPSIS
  Fetches external native runtime binaries (libmpv-2.dll, ffmpeg.exe, ffprobe.exe)
  and open-source GLSL upscaling shaders into ./release for local builds & CI.
.DESCRIPTION
  Crimson Cinema keeps its Git repository lightweight and license-clean by not
  committing large third-party binaries. Run this script once before building.
#>
[CmdletBinding()]
param(
    [switch]$SkipFfmpeg,
    [switch]$SkipMpv,
    [switch]$SkipShaders
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
$ReleaseDir = Join-Path $RepoRoot 'release'
$RuntimeDir = Join-Path $ReleaseDir 'runtime'
$ShadersDir = Join-Path $ReleaseDir 'shaders'
$TempDir = Join-Path $env:TEMP ('crimson-fetch-' + [guid]::NewGuid().ToString('N'))

New-Item -ItemType Directory -Force -Path $ReleaseDir, $RuntimeDir, $ShadersDir, $TempDir | Out-Null

function Get-SevenZip {
    $candidates = @(
        (Get-Command 7z -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source),
        'C:\Program Files\7-Zip\7z.exe',
        'C:\Program Files (x86)\7-Zip\7z.exe'
    ) | Where-Object { $_ -and (Test-Path $_) }
    return $candidates | Select-Object -First 1
}

try {
    $headers = @{ 'User-Agent' = 'CrimsonCinema-FetchRuntime/1.0' }

    # 1. Official libmpv-2.dll from shinchiro/mpv-winbuild-cmake
    if (-not $SkipMpv -and -not (Test-Path (Join-Path $ReleaseDir 'libmpv-2.dll'))) {
        Write-Host '[1/3] Fetching latest official libmpv-2.dll (shinchiro/mpv-winbuild-cmake)...' -ForegroundColor Cyan
        $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest' -Headers $headers
        $asset = $rel.assets | Where-Object { $_.name -match '^mpv-dev-x86_64-(?!v3).*\.7z$' } | Select-Object -First 1
        if (-not $asset) {
            $asset = $rel.assets | Where-Object { $_.name -match 'mpv-dev-x86_64.*\.7z$' } | Select-Object -First 1
        }
        if (-not $asset) { throw 'Could not locate mpv-dev-x86_64 .7z asset in latest release.' }

        $sevenZip = Get-SevenZip
        if (-not $sevenZip) {
            throw '7-Zip (7z.exe) is required to extract libmpv-2.dll. Install 7-Zip or place libmpv-2.dll directly in release/.'
        }
        $archive = Join-Path $TempDir $asset.name
        Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $archive -Headers $headers
        $extractDir = Join-Path $TempDir 'mpv'
        & $sevenZip x $archive "-o$extractDir" -y | Out-Null
        $dll = Get-ChildItem -Path $extractDir -Recurse -Filter 'libmpv-2.dll' | Select-Object -First 1
        if (-not $dll) { throw 'libmpv-2.dll not found inside archive.' }
        Copy-Item -Force $dll.FullName (Join-Path $ReleaseDir 'libmpv-2.dll')
        Write-Host "    -> Saved release/libmpv-2.dll ($($rel.tag_name))" -ForegroundColor Green
    } else {
        Write-Host '[1/3] libmpv-2.dll already present (or skipped).' -ForegroundColor DarkGray
    }

    # 2. Official FFmpeg & FFprobe (BtbN/FFmpeg-Builds win64-lgpl)
    if (-not $SkipFfmpeg -and (-not (Test-Path (Join-Path $RuntimeDir 'ffmpeg.exe')) -or -not (Test-Path (Join-Path $RuntimeDir 'ffprobe.exe')))) {
        Write-Host '[2/3] Fetching official FFmpeg + FFprobe (BtbN/FFmpeg-Builds)...' -ForegroundColor Cyan
        $ffRel = Invoke-RestMethod -Uri 'https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/latest' -Headers $headers
        $ffAsset = $ffRel.assets | Where-Object { $_.name -match 'ffmpeg-master-latest-win64-lgpl\.zip$' } | Select-Object -First 1
        if (-not $ffAsset) {
            $ffAsset = $ffRel.assets | Where-Object { $_.name -match 'win64-lgpl\.zip$' } | Select-Object -First 1
        }
        if (-not $ffAsset) { throw 'Could not locate win64-lgpl.zip in BtbN/FFmpeg-Builds.' }

        $ffZip = Join-Path $TempDir 'ffmpeg.zip'
        Invoke-WebRequest -Uri $ffAsset.browser_download_url -OutFile $ffZip -Headers $headers
        $ffOut = Join-Path $TempDir 'ffmpeg'
        Expand-Archive -Path $ffZip -DestinationPath $ffOut -Force
        foreach ($bin in @('ffmpeg.exe', 'ffprobe.exe')) {
            $found = Get-ChildItem -Path $ffOut -Recurse -Filter $bin | Select-Object -First 1
            if ($found) { Copy-Item -Force $found.FullName (Join-Path $RuntimeDir $bin) }
        }
        Write-Host '    -> Saved release/runtime/ffmpeg.exe & ffprobe.exe' -ForegroundColor Green
    } else {
        Write-Host '[2/3] ffmpeg.exe & ffprobe.exe already present (or skipped).' -ForegroundColor DarkGray
    }

    # 3. Open-Source GLSL Shaders (Anime4K & FSRCNNX)
    if (-not $SkipShaders) {
        Write-Host '[3/3] Fetching open-source GLSL upscaling shaders...' -ForegroundColor Cyan
        $shaders = @{
            'FSRCNNX_x2_8-0-4-1.glsl'               = 'https://raw.githubusercontent.com/igv/FSRCNN-TensorFlow/master/FSRCNNX_x2_8-0-4-1.glsl'
            'Anime4K_Clamp_Highlights.glsl'         = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Restore/Anime4K_Clamp_Highlights.glsl'
            'Anime4K_Restore_CNN_M.glsl'            = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Restore/Anime4K_Restore_CNN_M.glsl'
            'Anime4K_Restore_CNN_Soft_M.glsl'       = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Restore/Anime4K_Restore_CNN_Soft_M.glsl'
            'Anime4K_Restore_CNN_VL.glsl'           = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Restore/Anime4K_Restore_CNN_VL.glsl'
            'Anime4K_Upscale_CNN_x2_S.glsl'         = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Upscale/Anime4K_Upscale_CNN_x2_S.glsl'
            'Anime4K_Upscale_CNN_x2_M.glsl'         = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Upscale/Anime4K_Upscale_CNN_x2_M.glsl'
            'Anime4K_Upscale_CNN_x2_VL.glsl'        = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Upscale/Anime4K_Upscale_CNN_x2_VL.glsl'
            'Anime4K_Upscale_Denoise_CNN_x2_M.glsl' = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Upscale+Denoise/Anime4K_Upscale_Denoise_CNN_x2_M.glsl'
            'Anime4K_AutoDownscalePre_x2.glsl'      = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Upscale/Anime4K_AutoDownscalePre_x2.glsl'
            'Anime4K_AutoDownscalePre_x4.glsl'      = 'https://raw.githubusercontent.com/bloc97/Anime4K/master/glsl/Upscale/Anime4K_AutoDownscalePre_x4.glsl'
        }
        foreach ($kv in $shaders.GetEnumerator()) {
            $dst = Join-Path $ShadersDir $kv.Key
            if (-not (Test-Path $dst)) {
                try {
                    Invoke-WebRequest -Uri $kv.Value -OutFile $dst -Headers $headers
                } catch {
                    Write-Warning "Failed to download $($kv.Key): $_"
                }
            }
        }
        Write-Host '    -> Shaders ready in release/shaders/' -ForegroundColor Green
    }

    Write-Host "`nAll runtime dependencies are ready!" -ForegroundColor Green
}
finally {
    if (Test-Path $TempDir) { Remove-Item -Recurse -Force $TempDir -ErrorAction SilentlyContinue }
}
