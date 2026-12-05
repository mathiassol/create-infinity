# Shared helpers for the pack scripts. Dot-source this file: . "$PSScriptRoot\common.ps1"
# Written for Windows PowerShell 5.1 (built into every Windows) and PowerShell 7+.
# Keep this file ASCII-only: PowerShell 5.1 misreads UTF-8 files without a BOM.

# When Windows PowerShell 5.1 is started from PowerShell 7 it inherits PS7's module path and
# can't find built-in commands like Get-FileHash. Reset to the 5.1 defaults.
if ($PSVersionTable.PSEdition -ne 'Core') {
    $env:PSModulePath = (@(
        (Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'WindowsPowerShell\Modules'),
        (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules'),
        (Join-Path $env:SystemRoot 'system32\WindowsPowerShell\v1.0\Modules')
    ) -join ';')
}

$ErrorActionPreference = 'Stop'
# Git for Windows asks "Deletion of directory ... failed. Should I try again? (y/n)" when a folder is
# in use (Minecraft / the Modrinth app open). Never ask - just leave the folder, it does no harm.
$env:GIT_ASK_YESNO = 'false'
$ProgressPreference = 'SilentlyContinue'   # the progress bar makes downloads 10x slower on PS 5.1
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
} catch { }

$Root         = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$PackDir      = Join-Path $Root 'pack'
$ExtraDir     = Join-Path $PackDir 'extra'
$ManifestPath = Join-Path $PackDir 'manifest.json'
$PackInfoPath = Join-Path $PackDir 'pack.json'
$StatePath    = Join-Path $Root '.pack-state.json'
$UserAgent    = 'modpack-sync-scripts/1.0'
$EntryKeys    = @('path', 'title', 'slug', 'projectId', 'versionId', 'version', 'source', 'url',
                  'size', 'sha1', 'sha512', 'client', 'server')

# ---------------------------------------------------------------- output

function Write-Step([string]$Message) { Write-Host "==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "  + $Message" -ForegroundColor Green }
function Write-Gone([string]$Message) { Write-Host "  - $Message" -ForegroundColor DarkYellow }
function Write-Note([string]$Message) { Write-Host "  ! $Message" -ForegroundColor Yellow }

# ---------------------------------------------------------------- json

function Read-JsonFile([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $null }
    $text = [IO.File]::ReadAllText($Path)
    if ([string]::IsNullOrWhiteSpace($text)) { return $null }
    return ($text | ConvertFrom-Json)
}

function Format-JsonString([string]$s) {
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    foreach ($ch in $s.ToCharArray()) {
        $code = [int]$ch
        if ($code -eq 34) { [void]$sb.Append('\"') }
        elseif ($code -eq 92) { [void]$sb.Append('\\') }
        elseif ($code -lt 32) { [void]$sb.Append(('\u{0:x4}' -f $code)) }
        else { [void]$sb.Append($ch) }
    }
    [void]$sb.Append('"')
    return $sb.ToString()
}

# Stable, diff-friendly JSON writer (same output on every PowerShell version).
function Format-JsonValue($Value, [int]$Indent = 0) {
    $pad = '  ' * $Indent
    $inner = '  ' * ($Indent + 1)
    if ($null -eq $Value) { return 'null' }
    if ($Value -is [bool]) { if ($Value) { return 'true' } else { return 'false' } }
    if ($Value -is [string]) { return (Format-JsonString $Value) }
    if ($Value -is [int] -or $Value -is [long] -or $Value -is [double] -or $Value -is [decimal]) {
        return $Value.ToString([Globalization.CultureInfo]::InvariantCulture)
    }
    if ($Value -is [System.Collections.IDictionary]) {
        $keys = @($Value.Keys)
        if ($keys.Count -eq 0) { return '{}' }
        $parts = foreach ($k in $keys) { $inner + (Format-JsonString ([string]$k)) + ': ' + (Format-JsonValue $Value[$k] ($Indent + 1)) }
        return "{`n" + ($parts -join ",`n") + "`n$pad}"
    }
    if ($Value -is [System.Collections.IEnumerable]) {
        $items = @($Value)
        if ($items.Count -eq 0) { return '[]' }
        $parts = foreach ($i in $items) { $inner + (Format-JsonValue $i ($Indent + 1)) }
        return "[`n" + ($parts -join ",`n") + "`n$pad]"
    }
    # PSCustomObject (from ConvertFrom-Json)
    $props = @($Value.PSObject.Properties | Where-Object { $_.MemberType -eq 'NoteProperty' })
    if ($props.Count -eq 0) { return '{}' }
    $parts = foreach ($p in $props) { $inner + (Format-JsonString $p.Name) + ': ' + (Format-JsonValue $p.Value ($Indent + 1)) }
    return "{`n" + ($parts -join ",`n") + "`n$pad}"
}

function Write-TextFile([string]$Path, [string]$Text) {
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    [IO.File]::WriteAllText($Path, $Text.Replace("`r`n", "`n"), (New-Object System.Text.UTF8Encoding $false))
}

function Write-JsonFile([string]$Path, $Object) {
    Write-TextFile $Path ((Format-JsonValue $Object 0) + "`n")
}

# ---------------------------------------------------------------- pack data

function Get-PackInfo {
    $info = Read-JsonFile $PackInfoPath
    if (-not $info) { throw "pack/pack.json is missing. Is this the pack folder?" }
    return $info
}

function Get-ManifestEntries {
    $m = Read-JsonFile $ManifestPath
    if (-not $m) { return @() }
    return @($m.files | Where-Object { $_ })
}

function ConvertTo-Entry($Obj) {
    $e = [ordered]@{}
    foreach ($k in $EntryKeys) {
        $v = $null
        if ($Obj -is [System.Collections.IDictionary]) { if ($Obj.Contains($k)) { $v = $Obj[$k] } }
        else { $p = $Obj.PSObject.Properties[$k]; if ($p) { $v = $p.Value } }
        if ($null -ne $v -and "$v" -ne '') { $e[$k] = $v }
    }
    return $e
}

function Get-FullPath([string]$Rel) {
    return (Join-Path $Root ($Rel -replace '/', [IO.Path]::DirectorySeparatorChar))
}

function Get-FileSha([string]$Path, [string]$Algorithm = 'SHA1') {
    return (Get-FileHash -LiteralPath $Path -Algorithm $Algorithm).Hash.ToLowerInvariant()
}

# Files in the content folders (mods/, resourcepacks/, shaderpacks/) as "folder/name" paths.
function Get-ContentFiles($Info) {
    foreach ($folder in @($Info.contentFolders)) {
        $dir = Join-Path $Root $folder
        if (-not (Test-Path -LiteralPath $dir)) { continue }
        Get-ChildItem -LiteralPath $dir -File |
            Where-Object { $_.Extension -eq '.jar' -or $_.Extension -eq '.zip' } |
            ForEach-Object { "$folder/$($_.Name)" }
    }
}

# Local, per-computer state. Never committed (see .gitignore).
#   managed   = files sync installed (it may delete these when the pack drops them)
#   synced    = path -> sha1 of every pack file as of the last sync (the "base" for 3-way logic)
#   rpCopies  = shared resource pack -> "file|sha1" of the copy we put in resourcepacks/
#   repoFiles = path -> sha1 of every repo file as of the last zip update
function Get-State {
    $s = [ordered]@{ commit = $null; packVersion = $null; icon = $null; managed = @(); synced = @{}; rpCopies = @{}; repoFiles = @{} }
    $j = Read-JsonFile $StatePath
    if ($j) {
        if ($j.commit) { $s.commit = [string]$j.commit }
        if ($j.packVersion) { $s.packVersion = [string]$j.packVersion }
        if ($j.icon) { $s.icon = [string]$j.icon }
        if ($j.managed) { $s.managed = @($j.managed | Where-Object { $_ }) }
        if ($j.synced) { foreach ($p in $j.synced.PSObject.Properties) { $s.synced[$p.Name] = [string]$p.Value } }
        if ($j.rpCopies) { foreach ($p in $j.rpCopies.PSObject.Properties) { $s.rpCopies[$p.Name] = [string]$p.Value } }
        if ($j.repoFiles) { foreach ($p in $j.repoFiles.PSObject.Properties) { $s.repoFiles[$p.Name] = [string]$p.Value } }
    }
    return $s
}

function ConvertTo-SortedMap($Map) {
    $sorted = [ordered]@{}
    foreach ($k in ($Map.Keys | Sort-Object)) { $sorted[$k] = $Map[$k] }
    return $sorted
}

function Save-State($State) {
    $out = [ordered]@{
        commit      = $State.commit
        packVersion = $State.packVersion
        icon        = $State.icon
        managed     = @($State.managed | Sort-Object)
        synced      = (ConvertTo-SortedMap $State.synced)
        rpCopies    = (ConvertTo-SortedMap $State.rpCopies)
        repoFiles   = (ConvertTo-SortedMap $State.repoFiles)
    }
    Write-JsonFile $StatePath $out
}

# ---------------------------------------------------------------- network

function Save-Url([string]$Url, [string]$Destination) {
    for ($i = 1; $i -le 3; $i++) {
        try {
            Invoke-WebRequest -Uri $Url -OutFile $Destination -UseBasicParsing -UserAgent $UserAgent
            return
        } catch {
            if ($i -eq 3) { throw "Download failed: $Url ($($_.Exception.Message))" }
            Start-Sleep -Seconds (2 * $i)
        }
    }
}

# ---------------------------------------------------------------- git

function Test-GitInstalled { return [bool](Get-Command git -ErrorAction SilentlyContinue) }
function Test-GitRepo { return (Test-Path -LiteralPath (Join-Path $Root '.git')) -and (Test-GitInstalled) }

function Format-Arg([string]$a) {
    if ($a -match '[\s"]' -or $a -eq '') { return '"' + ($a -replace '"', '\"') + '"' }
    return $a
}

# Runs git with output going straight to the console. Returns the exit code.
function Invoke-GitLive([string[]]$GitArgs) {
    $all = @('-C', $Root) + $GitArgs
    $p = Start-Process -FilePath 'git' -ArgumentList (($all | ForEach-Object { Format-Arg $_ }) -join ' ') -NoNewWindow -Wait -PassThru
    return $p.ExitCode
}

# Fixes "untracked working tree files would be overwritten by merge" before a pull.
# That happens when someone else pushed a file (usually a config a mod just generated)
# that also exists here but was never committed. For each such file:
#   identical to the pushed one -> delete the local copy (nothing is lost)
#   different                   -> move the local copy to .pack-backup\<time>\ and let the pushed one win
function Clear-PullBlockers([string]$Branch) {
    if ((Invoke-GitLive @('fetch', '--quiet', 'origin', $Branch)) -ne 0) { return }
    $remote = "origin/$Branch"
    $added = @(Get-GitOutput @('-c', 'core.quotepath=off', 'diff', '--name-only', '--diff-filter=A', 'HEAD', $remote))
    $backupDir = $null
    foreach ($rel in $added) {
        if (-not $rel) { continue }
        $full = Get-FullPath $rel
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { continue }
        if (@(Get-GitOutput @('ls-files', '--', $rel)).Count -gt 0) { continue }   # tracked/staged: git handles it
        # hash-object applies the same line-ending rules git uses, so CRLF vs LF does not count as different
        $localId = @(Get-GitOutput @('hash-object', '--', $rel))[0]
        $remoteId = @(Get-GitOutput @('rev-parse', "${remote}:$rel"))[0]
        if ($localId -and $localId -eq $remoteId) {
            Remove-Item -LiteralPath $full -Force
            continue
        }
        if (-not $backupDir) { $backupDir = Join-Path $Root ('.pack-backup\' + (Get-Date -Format 'yyyy-MM-dd_HH-mm-ss')) }
        $dest = Join-Path $backupDir ($rel -replace '/', '\')
        $destParent = Split-Path -Parent $dest
        if (-not (Test-Path -LiteralPath $destParent)) { New-Item -ItemType Directory -Force -Path $destParent | Out-Null }
        Move-Item -LiteralPath $full -Destination $dest -Force
        Write-Note "$rel was also pushed by someone else - using theirs, yours is saved in $dest"
    }
}

# Gets the folder out of a half-finished pull ("you have unmerged files").
# That happens when 'git pull --rebase --autostash' puts your local changes back and one of them
# conflicts with what someone else pushed to the same file (often a config a mod rewrote by itself).
# For every conflicted file the pushed version wins and your copy (with both versions marked
# <<<<<<< / >>>>>>> inside) is saved in .pack-backup\<time>\. Returns $true if it fixed something.
function Resolve-PackConflicts {
    $gitDir = Join-Path $Root '.git'
    if ((Test-Path -LiteralPath (Join-Path $gitDir 'rebase-merge')) -or (Test-Path -LiteralPath (Join-Path $gitDir 'rebase-apply'))) {
        Get-GitOutput @('rebase', '--abort') | Out-Null
    }
    if (Test-Path -LiteralPath (Join-Path $gitDir 'MERGE_HEAD')) { Get-GitOutput @('merge', '--abort') | Out-Null }
    # A pull that was cancelled (Ctrl+C) can leave its set-aside changes behind as MERGE_AUTOSTASH,
    # which blocks the next pull ("cannot lock ref 'MERGE_AUTOSTASH': reference already exists").
    # Move them into the normal stash list (nothing is lost) and clear the ref.
    $leftover = @(Get-GitOutput @('rev-parse', '-q', '--verify', 'MERGE_AUTOSTASH'))[0]
    if ($leftover) {
        Get-GitOutput @('stash', 'store', '-m', 'leftover from a cancelled update', $leftover) | Out-Null
        Get-GitOutput @('update-ref', '-d', 'MERGE_AUTOSTASH') | Out-Null
        Write-Note 'cleaned up a cancelled update (your old local changes are kept in: git stash list)'
    }

    $unmerged = @(Get-GitOutput @('-c', 'core.quotepath=off', 'diff', '--name-only', '--diff-filter=U') | Where-Object { $_ })
    if ($unmerged.Count -eq 0) { return $false }

    $topStash = @(Get-GitOutput @('stash', 'list', '-n', '1'))[0]
    $backupDir = Join-Path $Root ('.pack-backup\' + (Get-Date -Format 'yyyy-MM-dd_HH-mm-ss'))
    foreach ($rel in $unmerged) {
        $full = Get-FullPath $rel
        if (Test-Path -LiteralPath $full -PathType Leaf) {
            $dest = Join-Path $backupDir ($rel -replace '/', '\')
            $destParent = Split-Path -Parent $dest
            if (-not (Test-Path -LiteralPath $destParent)) { New-Item -ItemType Directory -Force -Path $destParent | Out-Null }
            Copy-Item -LiteralPath $full -Destination $dest -Force
        }
        Get-GitOutput @('checkout', 'HEAD', '--', $rel) | Out-Null
        if ($script:GitExit -eq 0) {
            Write-Note "$rel conflicted with someone else's change - using theirs, yours is saved in $backupDir"
            continue
        }
        # Not in the pushed version any more. If it is now a local-only file (e.g. a config that
        # stopped being shared) keep yours; otherwise it was really removed from the pack.
        Get-GitOutput @('rm', '-q', '--cached', '--', $rel) | Out-Null
        Get-GitOutput @('check-ignore', '-q', '--', $rel) | Out-Null
        if ($script:GitExit -eq 0) {
            if ($full -and (Test-Path -LiteralPath $full)) {
                # the working file may contain conflict markers - prefer the clean copy from the stash
                if ($topStash -match 'autostash') { [void](Save-GitBlob "stash@{0}:$rel" $full) }
            }
            Write-Note "$rel is no longer shared - kept your version"
        } else {
            if (Test-Path -LiteralPath $full) { Remove-Item -LiteralPath $full -Force }
            Write-Note "$rel was removed from the pack - your copy is saved in $backupDir"
        }
    }
    Get-GitOutput @('reset', '-q') | Out-Null
    # The non-conflicting stashed changes were already put back; the stash is only a leftover now.
    if ($topStash -match 'autostash') { Get-GitOutput @('stash', 'drop', '-q') | Out-Null }
    return $true
}

# Writes one file from git history to disk, byte for byte.
function Save-GitBlob([string]$Spec, [string]$Destination) {
    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = 'git'
    $psi.Arguments = (@('-C', $Root, 'cat-file', 'blob', $Spec) | ForEach-Object { Format-Arg $_ }) -join ' '
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.CreateNoWindow = $true
    $dir = Split-Path -Parent $Destination
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    $p = [Diagnostics.Process]::Start($psi)
    $fs = [IO.File]::Create($Destination)
    try { $p.StandardOutput.BaseStream.CopyTo($fs) } finally { $fs.Close() }
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue }
    return ($p.ExitCode -eq 0)
}

# When a config stops being shared, git deletes it on everyone's next pull. Put those files back
# (they become local-only, ignored files) so nobody loses their settings. $Before = HEAD before the pull.
function Restore-DroppedConfigs([string]$Before) {
    if (-not $Before) { return }
    $gone = @(Get-GitOutput @('-c', 'core.quotepath=off', 'diff', '--name-only', '--diff-filter=D', $Before, 'HEAD', '--', 'config', 'defaultconfigs') | Where-Object { $_ })
    $n = 0
    foreach ($rel in $gone) {
        $full = Get-FullPath $rel
        if (Test-Path -LiteralPath $full) { continue }
        Get-GitOutput @('check-ignore', '-q', '--', $rel) | Out-Null
        if ($script:GitExit -ne 0) { continue }          # still shared -> it was really removed
        if (Save-GitBlob "${Before}:$rel" $full) { $n++ }
    }
    if ($n -gt 0) { Write-Ok "kept $n config file(s) that are no longer shared (they are yours now)" }
}

# Runs git and returns its stdout lines. Exit code is left in $script:GitExit.
function Get-GitOutput([string[]]$GitArgs) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $out = & git -C $Root @GitArgs 2>$null
        $script:GitExit = $LASTEXITCODE
        return $out
    } finally { $ErrorActionPreference = $old }
}
