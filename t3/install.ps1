<#
.SYNOPSIS
  Install or update T3 Code Antigravity Pulse from GitHub Releases or a local package.
.EXAMPLE
  .\install.ps1
  .\install.ps1 -FromDir "C:\path\to\extracted\t3-antigravity-pulse"
  .\install.ps1 -Repo "SadPull/t3-antigravity-pulse"
#>
param(
  [string]$Repo = "SadPull/t3-antigravity-pulse",
  [string]$FromDir = "",
  [string]$FromZip = "",
  [string]$Proxy = ""
)

$ErrorActionPreference = "Stop"

$T3Home = Join-Path $env:USERPROFILE ".t3"
$BinDir = Join-Path $T3Home "bin"
$PluginsRoot = Join-Path $T3Home "plugins"
$PluginDir = Join-Path $PluginsRoot "t3-antigravity-pulse"
$UserDataDir = Join-Path $T3Home "userdata"
$SettingsFile = Join-Path $UserDataDir "settings.json"
$LauncherDst = Join-Path $BinDir "antigravity-quota-bridge.pyw"
$RelaunchDst = Join-Path $BinDir "relaunch-t3-pulse.cmd"
$TaskName = "T3Code-Antigravity-Quota-Bridge"

function Find-Pythonw {
  $py = Get-Command pythonw.exe -ErrorAction SilentlyContinue
  if ($py) { return $py.Source }
  $py3 = Get-Command python.exe -ErrorAction SilentlyContinue
  if ($py3) {
    $cand = Join-Path (Split-Path $py3.Source) "pythonw.exe"
    if (Test-Path $cand) { return $cand }
    return $py3.Source
  }
  throw "Python 3.10+ is required (pythonw.exe / python.exe not found in PATH)."
}

function Get-EffectiveProxy {
  if ($Proxy) { return $Proxy }
  if ($env:HTTPS_PROXY) { return $env:HTTPS_PROXY }
  if ($env:https_proxy) { return $env:https_proxy }
  $gitCfg = Join-Path $env:USERPROFILE ".gitconfig"
  if (Test-Path $gitCfg) {
    $sec = ""
    foreach ($line in Get-Content $gitCfg) {
      $t = $line.Trim()
      if ($t -match "^\[(.+)\]$") { $sec = $Matches[1].ToLower() }
      elseif (($sec -eq "https" -or $sec -eq "http") -and $t -match "^proxy\s*=\s*(.+)$") {
        $v = $Matches[1].Trim().Trim('"').Trim("'")
        if ($v -match "^https?://") { return $v }
      }
    }
  }
  return ""
}

$tmpRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("t3-pulse-install-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tmpRoot | Out-Null

try {
  $sourceRoot = ""
  if ($FromDir) {
    $sourceRoot = (Resolve-Path $FromDir).Path
  } elseif ($FromZip) {
    $extractDir = Join-Path $tmpRoot "extract"
    Expand-Archive -Path $FromZip -DestinationPath $extractDir -Force
    $sourceRoot = Join-Path $extractDir "t3-antigravity-pulse"
  } else {
    $effProxy = Get-EffectiveProxy
    $webParams = @{ UseBasicParsing = $true; Headers = @{ "User-Agent" = "T3-Pulse-Installer" } }
    if ($effProxy) { $webParams["Proxy"] = $effProxy }

    Write-Host "Fetching latest release from https://github.com/$Repo ..."
    $rel = Invoke-RestMethod -Uri "https://api.github.com/repos/$Repo/releases/latest" @webParams
    $tag = $rel.tag_name
    $ver = $tag.TrimStart("v")
    $zipName = "t3-antigravity-pulse-$ver.zip"
    $shaName = "$zipName.sha256"
    $zipAsset = $rel.assets | Where-Object { $_.name -eq $zipName } | Select-Object -First 1
    $shaAsset = $rel.assets | Where-Object { $_.name -eq $shaName } | Select-Object -First 1
    if (-not $zipAsset -or -not $shaAsset) {
      throw "Release $tag is missing $zipName or $shaName."
    }
    $zipPath = Join-Path $tmpRoot $zipName
    $shaPath = Join-Path $tmpRoot $shaName
    Invoke-WebRequest -Uri $zipAsset.browser_download_url -OutFile $zipPath @webParams
    Invoke-WebRequest -Uri $shaAsset.browser_download_url -OutFile $shaPath @webParams
    $expected = (Get-Content $shaPath -Raw).Trim().Split()[0].ToLower()
    $actual = (Get-FileHash $zipPath -Algorithm SHA256).Hash.ToLower()
    if ($expected -ne $actual) {
      throw "SHA-256 verification failed! Expected $expected, got $actual."
    }
    Write-Host "Verified SHA-256 for $zipName ($tag)."
    $extractDir = Join-Path $tmpRoot "extract"
    Expand-Archive -Path $zipPath -DestinationPath $extractDir -Force
    $sourceRoot = Join-Path $extractDir "t3-antigravity-pulse"
  }

  if (-not (Test-Path (Join-Path $sourceRoot "plugin.json"))) {
    throw "Invalid package directory: missing plugin.json in $sourceRoot"
  }

  New-Item -ItemType Directory -Force -Path $BinDir, $PluginsRoot, $PluginDir | Out-Null

  # Copy runtime trees into ~/.t3/plugins/t3-antigravity-pulse
  foreach ($item in @("assets", "compat", "sidecars", "skills", "t3", "plugin.json", "upstream-sync.json")) {
    $srcItem = Join-Path $sourceRoot $item
    $dstItem = Join-Path $PluginDir $item
    if (-not (Test-Path $srcItem)) { continue }
    if (Test-Path $srcItem -PathType Container) {
      New-Item -ItemType Directory -Force -Path $dstItem | Out-Null
      Copy-Item -Path (Join-Path $srcItem "*") -Destination $dstItem -Recurse -Force
    } else {
      Copy-Item -Path $srcItem -Destination $dstItem -Force
    }
  }

  # Install thin supervisor launcher and relaunch helper in ~/.t3/bin
  Copy-Item -Path (Join-Path $PluginDir "t3\t3-pulse-launcher.pyw") -Destination $LauncherDst -Force
  Copy-Item -Path (Join-Path $PluginDir "t3\relaunch-t3-pulse.cmd") -Destination $RelaunchDst -Force

  # Ensure Windows logon Scheduled Task points to ~/.t3/bin/antigravity-quota-bridge.pyw
  $pythonw = Find-Pythonw
  $action = New-ScheduledTaskAction -Execute $pythonw -Argument "`"$LauncherDst`""
  $trigger = New-ScheduledTaskTrigger -AtLogOn
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
  try {
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
  } catch {
    Write-Warning "Could not update Scheduled Task '$TaskName': $_"
  }

  # Ensure T3 Code settings.json has the local quota endpoint configured
  if (Test-Path $SettingsFile) {
    try {
      $cfg = Get-Content $SettingsFile -Raw -Encoding UTF8 | ConvertFrom-Json
      if (-not $cfg.usageLimitSources) {
        $cfg | Add-Member -NotePropertyName usageLimitSources -NotePropertyValue ([pscustomobject]@{})
      }
      if (-not ($cfg.usageLimitSources.PSObject.Properties.Name -contains "http-127.0.0.1-3426")) {
        $cfg.usageLimitSources | Add-Member -NotePropertyName "http-127.0.0.1-3426" -NotePropertyValue ([pscustomobject]@{
          kind = "http"
          label = "Antigravity Quotas"
          url = "http://127.0.0.1:3426/quotas"
          managementKey = ""
          enabled = $true
        })
        $cfg | ConvertTo-Json -Depth 12 | Set-Content -Path $SettingsFile -Encoding UTF8
      }
    } catch {
      Write-Warning "Could not inspect ${SettingsFile}: $_"
    }
  }

  # Trigger reload on running bridge or start supervisor cleanly
  $reloaded = $false
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:3426/reload" -Method POST -Body "{}" -ContentType "application/json" -TimeoutSec 2 -UseBasicParsing
    if ($r.StatusCode -eq 200) { $reloaded = $true }
  } catch {}

  if (-not $reloaded) {
    $startedByTask = $false
    try {
      Start-ScheduledTask -TaskName $TaskName -ErrorAction Stop
      $startedByTask = $true
    } catch {}
    if (-not $startedByTask) {
      Start-Process -FilePath $pythonw -ArgumentList @("-B", $LauncherDst) -WorkingDirectory $BinDir -WindowStyle Hidden
    }
  }

  $manifest = Get-Content (Join-Path $PluginDir "plugin.json") -Raw -Encoding UTF8 | ConvertFrom-Json
  Write-Host "Installed T3 Code Antigravity Pulse v$($manifest.version) -> $PluginDir"
  Write-Host "Update source: https://github.com/$($manifest.updateRepo)/releases"
} finally {
  Remove-Item -Recurse -Force $tmpRoot -ErrorAction SilentlyContinue
}
