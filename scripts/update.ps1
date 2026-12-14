# Updates this Minecraft instance to the newest version of the pack.
#   With git (maintainers):  git pull, then sync mods.
#   Without git (players):   download the latest files from GitHub as a zip, then sync mods.
#
#   -Force  re-copy every pack file, resetting configs you changed back to the pack defaults
#   -Hook   for the Modrinth "pre-launch" hook: never block the game from starting

param([switch]$Force, [switch]$Hook)

. "$PSScriptRoot\common.ps1"

function Update-FromZip($Info, [bool]$ForceCopy) {
    $repo = $Info.repo
    $branch = $Info.branch
    $state = Get-State

    $sha = $null
    try {
        $commit = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/commits/$branch" -UserAgent $UserAgent `
            -Headers @{ Accept = 'application/vnd.github+json' }
        $sha = [string]$commit.sha
    } catch {
        Write-Note "could not ask GitHub for the latest version - downloading anyway"
    }
    if ($sha -and -not $ForceCopy -and $state.commit -eq $sha) {
        Write-Ok "pack files already at the latest version ($($sha.Substring(0, 7)))"
        return
    }

    $ref = if ($sha) { $sha } else { "refs/heads/$branch" }
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('pack-update-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path $tmp | Out-Null
    try {
        Write-Step "Downloading the latest pack files from github.com/$repo"
        $zip = Join-Path $tmp 'pack.zip'
        Save-Url "https://codeload.github.com/$repo/zip/$ref" $zip
        $unz = Join-Path $tmp 'x'
        Expand-Archive -LiteralPath $zip -DestinationPath $unz -Force
        $top = @(Get-ChildItem -LiteralPath $unz -Directory)[0].FullName

        $newFiles = @{}
        $copied = 0
        foreach ($f in Get-ChildItem -LiteralPath $top -Recurse -File -Force) {
            $rel = $f.FullName.Substring($top.Length + 1) -replace '\\', '/'
            if ($rel -like '.git*' -or $rel -like '.github/*' -or $rel -like 'server/*') { continue }  # server/ = dedicated server tooling, not for players
            $hash = Get-FileSha $f.FullName 'SHA1'
            $newFiles[$rel] = $hash
            $dest = Get-FullPath $rel
            $exists = Test-Path -LiteralPath $dest
            # Pack/tool files must always match the repo. For everything else (configs):
            # unchanged upstream since last update -> keep the local copy (keeps your own tweaks).
            $toolFile = $rel -like 'pack/*' -or $rel -like 'scripts/*' -or $rel -like '*.bat' -or $rel -like '*.md'
            if ($exists -and -not $ForceCopy -and -not $toolFile -and $state.repoFiles[$rel] -eq $hash) { continue }
            if ($exists -and (Get-FileSha $dest 'SHA1') -eq $hash) { continue }
            $dir = Split-Path -Parent $dest
            if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
            Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
            $copied++
        }
        foreach ($rel in @($state.repoFiles.Keys)) {
            if ($newFiles.ContainsKey($rel)) { continue }
            # A config that is no longer shared stays as your own file instead of being deleted.
            if ($rel -like 'config/*' -or $rel -like 'defaultconfigs/*') { continue }
            $dest = Get-FullPath $rel
            if (Test-Path -LiteralPath $dest) { Remove-Item -LiteralPath $dest -Force; Write-Gone "removed $rel" }
        }
        Write-Ok "$copied pack file(s) updated"

        $state = Get-State
        $state.repoFiles = $newFiles
        $state.commit = $sha
        Save-State $state
    } finally {
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

try {
    $info = Get-PackInfo
    Write-Host ''
    Write-Host "  $($info.name) updater" -ForegroundColor White
    Write-Host ''

    if (Test-GitRepo) {
        Write-Step 'Pulling the latest changes with git'
        $env:PACK_SKIP_HOOK = '1'   # we sync ourselves below
        [void](Resolve-PackConflicts)          # left over from an earlier pull
        $before = @(Get-GitOutput @('rev-parse', 'HEAD'))[0]
        Clear-PullBlockers $info.branch
        $code = Invoke-GitLive @('pull', '--rebase', '--autostash')
        $fixed = Resolve-PackConflicts          # the pull itself may leave conflicts behind
        if ($code -ne 0 -and -not $fixed) { throw "git pull failed. Run 'git status' to see what is going on, then try again." }
        Restore-DroppedConfigs $before
        if ($Force) { Write-Note "repair restores the mods; configs in a git folder are reset with: git checkout -- config" }
    } else {
        Update-FromZip $info ([bool]$Force)
    }

    & "$PSScriptRoot\sync.ps1" -Force:([bool]$Force)
    $syncFailed = ($LASTEXITCODE -ne 0)

    # Warn when the pack moved to a new Minecraft / mod loader version.
    $info = Get-PackInfo
    $want = "$($info.minecraft) / $($info.loader) $($info.loaderVersion)"
    $state = Get-State
    if ($state.packVersion -and $state.packVersion -ne $want) {
        Write-Host ''
        Write-Host '  !!! The pack now uses a different Minecraft / loader version !!!' -ForegroundColor Magenta
        Write-Host "  Was: $($state.packVersion)" -ForegroundColor Magenta
        Write-Host "  Now: $want" -ForegroundColor Magenta
        Write-Host '  In the Modrinth app: open the instance > Settings > Installation and change it to match.' -ForegroundColor Magenta
    }
    $state.packVersion = $want
    Save-State $state

    if ($syncFailed) { throw 'some mods could not be synced (see above)' }
    Write-Host ''
    Write-Host '  Done - you are on the latest version. Have fun!' -ForegroundColor Green
    exit 0
} catch {
    Write-Host ''
    Write-Host "  Update failed: $($_.Exception.Message)" -ForegroundColor Red
    if ($Hook) { Write-Host '  Starting the game anyway.' -ForegroundColor Yellow; exit 0 }
    exit 1
}
