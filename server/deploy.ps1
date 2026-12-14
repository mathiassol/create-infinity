# Deploys the server panel (server/panel) to the "mc" pod. Minecraft keeps running.
# Usage: powershell -File server\deploy.ps1
# Needs the cloudify CLI, logged in (cloudify login ...).
param([string]$Pod = 'mc')
$ErrorActionPreference = 'Stop'

if (-not (Get-Command cloudify -ErrorAction SilentlyContinue)) { throw 'cloudify CLI not found on PATH' }
$src = Join-Path $PSScriptRoot 'panel'

function Invoke-Cfy {
    $out = & cloudify @args 2>&1
    if ($LASTEXITCODE -ne 0) { throw "cloudify $($args -join ' ') failed: $out" }
    $out
}

Write-Host "Uploading panel to ${Pod}:/data/panel ..."
Invoke-Cfy exec $Pod --sh 'rm -rf /data/panel.new && mkdir -p /data/panel.new' | Out-Null
foreach ($item in Get-ChildItem -LiteralPath $src) {
    Invoke-Cfy cp $item.FullName "${Pod}:/data/panel.new/" | Out-Null
}
# swap in atomically, then ask the running panel to restart itself (SIGUSR2 = leave Minecraft running)
Invoke-Cfy exec $Pod --sh 'rm -rf /data/panel.old; [ -d /data/panel ] && mv /data/panel /data/panel.old; mv /data/panel.new /data/panel && rm -rf /data/panel.old; [ -f /data/state/panel.pid ] && kill -USR2 $(cat /data/state/panel.pid) 2>/dev/null; true' | Out-Null
Write-Host 'Deployed. The panel restarts in a few seconds; Minecraft keeps running.'
