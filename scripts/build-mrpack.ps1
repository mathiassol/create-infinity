# Builds a Modrinth modpack file (.mrpack) from pack/manifest.json + the override folders.
# GitHub Actions runs this on every push and attaches the result to a release.
# Anyone can import that file in the Modrinth app: + (Create instance) > Import > choose file.

param([string]$OutDir, [string]$Version)

. "$PSScriptRoot\common.ps1"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$info = Get-PackInfo
$entries = @(Get-ManifestEntries)
if (-not $OutDir) { $OutDir = Join-Path $Root 'dist' }
if (-not $Version) { $Version = Get-Date -Format 'yyyy.MM.dd' }
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$files = @()
foreach ($e in $entries) {
    if ($e.source -eq 'repo') { continue }   # shipped as an override instead
    # Everything in the pack is meant to be installed on clients, so "optional" becomes "required".
    $client = if ($e.client -eq 'unsupported') { 'unsupported' } else { 'required' }
    $server = if ($e.server) { $e.server } else { 'required' }
    $files += [ordered]@{
        path      = $e.path
        hashes    = [ordered]@{ sha1 = $e.sha1; sha512 = $e.sha512 }
        env       = [ordered]@{ client = $client; server = $server }
        downloads = @($e.url)
        fileSize  = [long]$e.size
    }
    # Shared texture packs also go straight into resourcepacks/ so new players have them right away.
    if ($e.path -like 'shared-resourcepacks/*') {
        $files += [ordered]@{
            path      = 'resourcepacks/' + (Split-Path -Leaf $e.path)
            hashes    = [ordered]@{ sha1 = $e.sha1; sha512 = $e.sha512 }
            env       = [ordered]@{ client = 'required'; server = 'unsupported' }
            downloads = @($e.url)
            fileSize  = [long]$e.size
        }
    }
}
$deps = [ordered]@{ minecraft = $info.minecraft }
$deps[$info.loader] = $info.loaderVersion

$index = [ordered]@{
    formatVersion = 1
    game          = 'minecraft'
    versionId     = $Version
    name          = $info.name
    summary       = $info.summary
    files         = $files
    dependencies  = $deps
}

$fileName = ($info.name -replace '[^A-Za-z0-9]+', '-') + '.mrpack'
$out = Join-Path $OutDir $fileName
if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Force }

$stream = [IO.File]::Open($out, [IO.FileMode]::CreateNew)
$zip = New-Object System.IO.Compression.ZipArchive($stream, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    $entry = $zip.CreateEntry('modrinth.index.json')
    $writer = New-Object System.IO.StreamWriter($entry.Open(), (New-Object System.Text.UTF8Encoding $false))
    $writer.Write((Format-JsonValue $index 0))
    $writer.Dispose()

    $added = @{}
    function Add-Override([string]$Source, [string]$Rel) {
        if ($added.ContainsKey($Rel)) { return }
        $added[$Rel] = $true
        [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $Source, "overrides/$Rel", [System.IO.Compression.CompressionLevel]::Optimal)
    }

    # Files that are not on Modrinth go to their real location.
    foreach ($e in $entries) {
        if ($e.source -ne 'repo') { continue }
        Add-Override (Join-Path $ExtraDir ($e.path -replace '/', [IO.Path]::DirectorySeparatorChar)) $e.path
    }
    # Folders and root files listed in pack.json "overrides".
    foreach ($item in @($info.overrides)) {
        $src = Join-Path $Root $item
        if (Test-Path -LiteralPath $src -PathType Leaf) { Add-Override $src $item; continue }
        if (-not (Test-Path -LiteralPath $src)) { continue }
        foreach ($f in Get-ChildItem -LiteralPath $src -Recurse -File -Force) {
            $rel = $item + '/' + ($f.FullName.Substring($src.Length + 1) -replace '\\', '/')
            Add-Override $f.FullName $rel
        }
    }
} finally {
    $zip.Dispose()
    $stream.Dispose()
}

Write-TextFile (Join-Path $OutDir 'version.txt') $Version
Write-Ok "built $out ($($files.Count) downloads, version $Version)"
