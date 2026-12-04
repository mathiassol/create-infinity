# Makes mods/, resourcepacks/ and shaderpacks/ match pack/manifest.json.
#  - downloads missing or outdated files (hash-checked)
#  - removes files that an earlier sync installed but the pack no longer has
#  - never touches files you added yourself (it only warns about them)
#  - respects mods you disabled in the Modrinth app (*.jar.disabled)
# Runs automatically from update.bat, publish.bat and after every `git pull`.

param([switch]$Force)

. "$PSScriptRoot\common.ps1"

$info    = Get-PackInfo
$entries = @(Get-ManifestEntries)
$state   = Get-State

$wanted = @{}
foreach ($e in $entries) { $wanted[$e.path] = $e }

Write-Step "Syncing $($entries.Count) pack files"
$failed = @()
$stillManaged = @()
$changes = 0

# 1. Remove files the pack used to have.
foreach ($rel in @($state.managed)) {
    if ($wanted.ContainsKey($rel)) { continue }
    $full = Get-FullPath $rel
    $gone = $true
    foreach ($f in @($full, "$full.disabled")) {
        if (-not (Test-Path -LiteralPath $f)) { continue }
        try {
            Remove-Item -LiteralPath $f -Force
            Write-Gone "removed $rel"
            $changes++
        } catch {
            $gone = $false
            $failed += "could not remove $rel (is Minecraft running?)"
        }
    }
    if (-not $gone) { $stillManaged += $rel }
}

# 2. Install / update everything in the manifest.
#    3-way rule: a pack file that is missing locally but did NOT change in the pack since the
#    last sync was removed/replaced by you on purpose (e.g. you are testing a mod update you
#    haven't published yet) - leave it alone. -Force (repair.bat) restores everything.
$oldSynced = $state.synced
$newSynced = @{}
$firstRun = ($oldSynced.Count -eq 0)
foreach ($e in $entries) {
    $full = Get-FullPath $e.path
    if (Test-Path -LiteralPath "$full.disabled") {
        Write-Note "$($e.path) is disabled on this computer - leaving it off"
        $newSynced[$e.path] = $e.sha1
        continue
    }
    if ((Test-Path -LiteralPath $full) -and ((Get-FileSha $full 'SHA1') -eq $e.sha1)) { $newSynced[$e.path] = $e.sha1; continue }
    if (-not $Force -and -not $firstRun -and $oldSynced[$e.path] -eq $e.sha1) {
        Write-Note "$($e.path) was removed/changed by you - keeping your version (repair.bat restores it)"
        $newSynced[$e.path] = $e.sha1
        continue
    }

    $tmp = "$full.part"
    try {
        $dir = Split-Path -Parent $full
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
        $extra = Join-Path $ExtraDir ($e.path -replace '/', [IO.Path]::DirectorySeparatorChar)
        if ($e.source -eq 'repo' -and (Test-Path -LiteralPath $extra)) {
            Copy-Item -LiteralPath $extra -Destination $tmp -Force
        } elseif ($e.source -eq 'repo') {
            Save-Url "https://raw.githubusercontent.com/$($info.repo)/$($info.branch)/pack/extra/$($e.path)" $tmp
        } else {
            Save-Url $e.url $tmp
        }
        if ((Get-FileSha $tmp 'SHA512') -ne $e.sha512) { throw "downloaded file is corrupt (hash mismatch)" }
        Move-Item -LiteralPath $tmp -Destination $full -Force
        Write-Ok "installed $($e.path)"
        $newSynced[$e.path] = $e.sha1
        $changes++
    } catch {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
        $failed += "$($e.path): $($_.Exception.Message)"
    }
}

# 3. Warn about files that are not part of the pack.
$extraFiles = @(Get-ContentFiles $info | Where-Object { -not $wanted.ContainsKey($_) })
foreach ($rel in $extraFiles) {
    Write-Note "$rel is not part of the pack (yours? fine. Duplicate mod crash? delete it)"
}

$state = Get-State   # re-read: update.ps1 may have written to it
$state.managed = @(@($entries | ForEach-Object { $_.path }) + $stillManaged | Select-Object -Unique)
$state.synced = $newSynced

# 4. Pack icon -> Modrinth app (only when the pack's icon changed, so a custom icon
#    you picked yourself stays until the pack gets a new one).
$iconFile = Join-Path $Root 'icon.png'
if (Test-Path -LiteralPath $iconFile) {
    $iconSha = Get-FileSha $iconFile 'SHA1'
    if ($state.icon -ne $iconSha) {
        . "$PSScriptRoot\appdb.ps1"
        if (Set-AppIcon $iconFile) {
            Write-Ok 'instance icon updated (restart the Modrinth app if it still shows the old one)'
            $state.icon = $iconSha
        }
    }
}
Save-State $state

if ($failed.Count -gt 0) {
    Write-Host ''
    Write-Host 'Some files could not be synced:' -ForegroundColor Red
    foreach ($f in $failed) { Write-Host "  x $f" -ForegroundColor Red }
    Write-Host 'Close Minecraft, check your internet connection, and run update.bat again.' -ForegroundColor Red
    exit 1
}
if ($changes -eq 0) { Write-Ok 'all files already up to date' }
exit 0
