# Create Infinity updater - a small window instead of a terminal.
#
# Runs scripts\update.ps1 in the background (no console) and shows a friendly status + progress bar.
# Nothing to install: Windows PowerShell 5.1 and Windows Forms ship with Windows 10/11.
#
# Started without any console window through:  conhost.exe --headless powershell.exe ... -File updater-gui.ps1
#   - by the Modrinth app's pre-launch hook (-OnLaunch): runs every time you press Play, closes by itself
#   - by the "Update Create Infinity" shortcut (desktop / instance folder)
#
# Keep this file ASCII-only (Windows PowerShell 5.1 reads scripts as ANSI).

param([switch]$OnLaunch)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$packName = 'Create Infinity'
try { $packName = (Get-Content -Raw -LiteralPath (Join-Path $Root 'pack\pack.json') | ConvertFrom-Json).name } catch { }

# Only one updater at a time (shortcut + Play button at once).
$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\CreateInfinityUpdater', [ref]$createdNew)
if (-not $createdNew) { exit 0 }

# ------------------------------------------------------------------ colors / fonts (Modrinth-ish dark)
$cBack   = [Drawing.Color]::FromArgb(27, 28, 32)
$cPanel  = [Drawing.Color]::FromArgb(38, 40, 46)
$cText   = [Drawing.Color]::FromArgb(236, 237, 240)
$cMuted  = [Drawing.Color]::FromArgb(160, 164, 172)
$cGreen  = [Drawing.Color]::FromArgb(27, 217, 106)
$cRed    = [Drawing.Color]::FromArgb(255, 99, 99)
$cYellow = [Drawing.Color]::FromArgb(255, 196, 64)
$fTitle  = New-Object Drawing.Font('Segoe UI Semibold', 15)
$fStatus = New-Object Drawing.Font('Segoe UI', 10)
$fSmall  = New-Object Drawing.Font('Segoe UI', 9)
$fLog    = New-Object Drawing.Font('Consolas', 8.5)

# ------------------------------------------------------------------ window
$form = New-Object Windows.Forms.Form
$form.Text = "$packName updater"
$form.ClientSize = New-Object Drawing.Size(520, 196)
$form.FormBorderStyle = 'FixedSingle'
$form.MaximizeBox = $false
$form.StartPosition = 'CenterScreen'
$form.BackColor = $cBack
$form.ForeColor = $cText
$form.Font = $fStatus
if ($OnLaunch) { $form.TopMost = $true }

$logo = New-Object Windows.Forms.PictureBox
$logo.Location = New-Object Drawing.Point(20, 20)
$logo.Size = New-Object Drawing.Size(64, 64)
$logo.SizeMode = 'Zoom'
$iconPath = Join-Path $Root 'icon.png'
if (Test-Path -LiteralPath $iconPath) {
    try {
        $bmp = New-Object Drawing.Bitmap($iconPath)
        $logo.Image = $bmp
        $form.Icon = [Drawing.Icon]::FromHandle((New-Object Drawing.Bitmap($bmp, 32, 32)).GetHicon())
    } catch { }
}
$form.Controls.Add($logo)

$title = New-Object Windows.Forms.Label
$title.Text = $packName
$title.Font = $fTitle
$title.AutoSize = $true
$title.Location = New-Object Drawing.Point(98, 16)
$form.Controls.Add($title)

$status = New-Object Windows.Forms.Label
$status.Text = 'Checking for updates...'
$status.Location = New-Object Drawing.Point(100, 52)
$status.Size = New-Object Drawing.Size(400, 40)
$form.Controls.Add($status)

$progress = New-Object Windows.Forms.ProgressBar
$progress.Location = New-Object Drawing.Point(100, 96)
$progress.Size = New-Object Drawing.Size(400, 12)
$progress.Style = 'Marquee'
$progress.MarqueeAnimationSpeed = 25
$form.Controls.Add($progress)

$detailsLink = New-Object Windows.Forms.LinkLabel
$detailsLink.Text = 'Show details'
$detailsLink.Font = $fSmall
$detailsLink.AutoSize = $true
$detailsLink.Location = New-Object Drawing.Point(97, 118)
$detailsLink.LinkColor = $cMuted
$detailsLink.ActiveLinkColor = $cText
$form.Controls.Add($detailsLink)

$btnMain = New-Object Windows.Forms.Button
$btnMain.Size = New-Object Drawing.Size(120, 32)
$btnMain.Location = New-Object Drawing.Point(380, 150)
$btnMain.FlatStyle = 'Flat'
$btnMain.FlatAppearance.BorderSize = 0
$btnMain.BackColor = $cGreen
$btnMain.ForeColor = [Drawing.Color]::Black
$btnMain.Visible = $false
$form.Controls.Add($btnMain)

$btnSecond = New-Object Windows.Forms.Button
$btnSecond.Size = New-Object Drawing.Size(120, 32)
$btnSecond.Location = New-Object Drawing.Point(250, 150)
$btnSecond.FlatStyle = 'Flat'
$btnSecond.FlatAppearance.BorderColor = $cPanel
$btnSecond.BackColor = $cPanel
$btnSecond.ForeColor = $cText
$btnSecond.Visible = $false
$form.Controls.Add($btnSecond)

$log = New-Object Windows.Forms.TextBox
$log.Multiline = $true
$log.ReadOnly = $true
$log.ScrollBars = 'Vertical'
$log.WordWrap = $false
$log.Font = $fLog
$log.BackColor = $cPanel
$log.ForeColor = $cText
$log.BorderStyle = 'None'
$log.Location = New-Object Drawing.Point(20, 196)
$log.Size = New-Object Drawing.Size(480, 210)
$log.Visible = $false
$form.Controls.Add($log)

function Set-Details([bool]$Show) {
    $log.Visible = $Show
    $form.ClientSize = New-Object Drawing.Size(520, $(if ($Show) { 420 } else { 196 }))
    $detailsLink.Text = $(if ($Show) { 'Hide details' } else { 'Show details' })
}
$detailsLink.Add_LinkClicked({ Set-Details (-not $log.Visible) })

# ------------------------------------------------------------------ the update itself (background, no window)
$script:proc = $null
$script:task = $null
$script:running = $false
$script:mods = 0
$script:versionWarning = $null
$script:lastStep = ''

function Start-Update {
    $log.Clear()
    $script:mods = 0
    $script:versionWarning = $null
    $status.ForeColor = $cText
    $status.Text = 'Checking for updates...'
    $progress.Style = 'Marquee'
    $btnMain.Visible = $false
    $btnSecond.Visible = $false
    $form.ControlBox = $false   # no closing halfway through an update

    $update = (Join-Path $PSScriptRoot 'update.ps1') -replace "'", "''"
    $cmd = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; `$ProgressPreference = 'SilentlyContinue'; " +
           "try { & '$update' *>&1 | ForEach-Object { `"`$_`" } } catch { `"  Update failed: `$(`$_.Exception.Message)`"; exit 1 }; exit `$LASTEXITCODE"

    $psi = New-Object Diagnostics.ProcessStartInfo
    $psi.FileName = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($cmd))   # no quoting problems
    $psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -EncodedCommand $encoded"
    $psi.WorkingDirectory = $Root
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [Text.Encoding]::UTF8
    $psi.EnvironmentVariables['GIT_TERMINAL_PROMPT'] = '0'   # nobody can answer a prompt here
    $psi.EnvironmentVariables['GIT_ASK_YESNO'] = 'false'
    $psi.EnvironmentVariables['PSModulePath'] = ''           # PowerShell 7 leaks this into 5.1

    $script:proc = [Diagnostics.Process]::Start($psi)
    $script:task = $script:proc.StandardOutput.ReadLineAsync()
    $script:errTask = $script:proc.StandardError.ReadToEndAsync()
    $script:running = $true
    $timer.Start()
}

function Add-LogLine([string]$Line) {
    $log.AppendText($Line + "`r`n")
    $t = $Line.Trim()
    if ($t.StartsWith('==> ')) {
        $script:lastStep = $t.Substring(4)
        $status.Text = $script:lastStep
    } elseif ($t -match '^\+ installed ') {
        $script:mods++
        $status.Text = "Downloading mods... ($($script:mods))"
    } elseif ($t -like '*different Minecraft / loader version*') {
        $script:versionWarning = 'The pack now needs a different Minecraft / NeoForge version.'
    } elseif ($t -like 'Now: *' -and $script:versionWarning) {
        $script:versionWarning += " It needs: $($t.Substring(5)).`nIn the Modrinth app: open the instance > Settings > Installation and change it to match."
    }
}

function Complete-Update([int]$Code) {
    $script:running = $false
    $timer.Stop()
    $form.ControlBox = $true
    $progress.Style = 'Blocks'
    $progress.Value = 100
    $errText = ''
    try { $errText = $script:errTask.Result } catch { }
    if ($errText) { $log.AppendText($errText) }

    if ($Code -eq 0 -and -not $script:versionWarning) {
        $status.ForeColor = $cGreen
        $status.Text = $(if ($OnLaunch) { "You're up to date - starting the game..." } else { "You're up to date! You can start the game." })
        if ($OnLaunch) {
            # script: scope - the tick runs after this function has returned
            $script:closer = New-Object Windows.Forms.Timer
            $script:closer.Interval = 1200
            $script:closer.Add_Tick({ $script:closer.Stop(); $form.Close() })
            $script:closer.Start()
            $btnMain.Text = 'Close'        # fallback, in case the timer is ever slow
            $btnMain.Visible = $true
        } else {
            $btnMain.Text = 'Close'
            $btnMain.Visible = $true
            $btnMain.Focus()
        }
        return
    }

    if ($script:versionWarning) {
        $status.ForeColor = $cYellow
        $status.Text = $script:versionWarning
        $form.ClientSize = New-Object Drawing.Size(520, 196)
    } else {
        $status.ForeColor = $cRed
        $status.Text = $(if ($OnLaunch) { "Couldn't update right now - you can still play your current version." } else { "Couldn't update. Check your internet, close Minecraft and try again." })
        $progress.Value = 0
        Set-Details $true
    }
    $btnMain.Text = $(if ($OnLaunch) { 'Play anyway' } else { 'Close' })
    $btnMain.Visible = $true
    $btnSecond.Text = 'Copy details'
    $btnSecond.Visible = $true
    $btnMain.Focus()
}

$timer = New-Object Windows.Forms.Timer
$timer.Interval = 80
$timer.Add_Tick({
    # Read every line that is ready (single-threaded: no cross-thread UI calls).
    while ($script:task -and $script:task.IsCompleted) {
        $line = $script:task.Result
        if ($null -eq $line) { $script:task = $null; break }
        Add-LogLine $line
        $script:task = $script:proc.StandardOutput.ReadLineAsync()
    }
    if (-not $script:task -and $script:proc.HasExited) {
        $script:proc.WaitForExit()
        Complete-Update $script:proc.ExitCode
    }
})

$btnMain.Add_Click({ $form.Close() })
$btnSecond.Add_Click({
    try { [Windows.Forms.Clipboard]::SetText($log.Text); $btnSecond.Text = 'Copied!' } catch { }
})
$form.Add_FormClosing({
    param($s, $e)
    if ($script:running) { $e.Cancel = $true }   # the update is still running
})
$form.Add_Shown({ $form.Activate(); Start-Update })

[void]$form.ShowDialog()
$mutex.ReleaseMutex()
exit 0   # never block the game (the pre-launch hook goes through conhost, which always reports 0 anyway)
