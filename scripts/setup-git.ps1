# Turns this instance folder into a git clone of the pack repo (for maintainers).
# Safe to run on a folder that was installed from the .mrpack or kept up to date with update.bat.
# Safe to run again - it only fixes what is missing.

. "$PSScriptRoot\common.ps1"

if (-not (Test-GitInstalled)) {
    Write-Host 'Git is not installed.' -ForegroundColor Red
    Write-Host 'Install it with:  winget install --id Git.Git -e   (or https://git-scm.com/download/win)'
    Write-Host 'Then close this window and run setup-git.bat again.'
    exit 1
}

$info = Get-PackInfo
$branch = $info.branch
$url = "https://github.com/$($info.repo).git"
$env:PACK_SKIP_HOOK = '1'

if (-not (Test-Path -LiteralPath (Join-Path $Root '.git'))) {
    Write-Step "Connecting this folder to $url"
    if ((Invoke-GitLive @('init', '-q', '-b', $branch)) -ne 0) { throw 'git init failed' }
    if ((Invoke-GitLive @('remote', 'add', 'origin', $url)) -ne 0) { throw 'git remote add failed' }
    if ((Invoke-GitLive @('fetch', '-q', 'origin', $branch)) -ne 0) { throw 'git fetch failed' }
    # Adopt the repo history without touching mods or your worlds, then make pack files match.
    if ((Invoke-GitLive @('reset', '-q', "origin/$branch")) -ne 0) { throw 'git reset failed' }
    if ((Invoke-GitLive @('checkout', '-q', '--', '.')) -ne 0) { throw 'git checkout failed' }
    Write-Ok 'connected'
} else {
    Write-Ok 'already a git folder'
}

Get-GitOutput @('branch', "--set-upstream-to=origin/$branch") | Out-Null
foreach ($pair in @(@('core.hooksPath', '.githooks'), @('pull.rebase', 'true'), @('rebase.autoStash', 'true'), @('push.autoSetupRemote', 'true'))) {
    Invoke-GitLive @('config', $pair[0], $pair[1]) | Out-Null
}
Write-Ok 'git pull now also syncs mods automatically'

$name = (Get-GitOutput @('config', 'user.name')) -join ''
$mail = (Get-GitOutput @('config', 'user.email')) -join ''
if (-not $name) {
    $name = Read-Host 'Your name for commits (e.g. your GitHub username)'
    Invoke-GitLive @('config', '--global', 'user.name', $name) | Out-Null
}
if (-not $mail) {
    Write-Host 'Tip: use <username>@users.noreply.github.com to keep your real email private.'
    $mail = Read-Host 'Your email for commits'
    Invoke-GitLive @('config', '--global', 'user.email', $mail) | Out-Null
}

& "$PSScriptRoot\sync.ps1"

Write-Host ''
Write-Host '  All set. You are now a maintainer:' -ForegroundColor Green
Write-Host '   - update.bat / git pull   get the newest pack'
Write-Host '   - publish.bat             publish your mod + config changes to everyone'
Write-Host '  The first push opens a browser window to log in to GitHub.'
