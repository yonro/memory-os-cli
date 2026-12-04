$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http

function Resolve-Target {
  $targetAgent = $null
  $targetWarning = $null
  $resolvedDir = $null

  $isWinPlatform = if ($null -ne $IsWindows) { [bool]$IsWindows } else { $env:OS -eq 'Windows_NT' -or [System.Environment]::OSVersion.Platform -eq 'Win32NT' }
  $homeDir = if ($env:USERPROFILE) { $env:USERPROFILE } elseif ($env:HOME) { $env:HOME } else { (Get-Item -LiteralPath '~').FullName }
  if (-not $isWinPlatform -and $env:HOME) { $homeDir = $env:HOME }
  $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $homeDir '.codex' }
  $claudeHome = Join-Path $homeDir '.claude'

  # Rule a: XMEMO_SKILL_DIR if set (unchanged behaviour)
  if ($env:XMEMO_SKILL_DIR) {
    $resolvedDir = $env:XMEMO_SKILL_DIR
    $targetAgent = 'custom'
  }
  # Rule b: XMEMO_SKILL_AGENT=claude-code|codex (explicit)
  elseif ($env:XMEMO_SKILL_AGENT) {
    switch ($env:XMEMO_SKILL_AGENT.ToLower()) {
      'claude-code' {
        $targetAgent = 'claude-code'
        $resolvedDir = Join-Path (Join-Path $claudeHome 'skills') 'xmemo-memory'
      }
      'claude' {
        $targetAgent = 'claude-code'
        $resolvedDir = Join-Path (Join-Path $claudeHome 'skills') 'xmemo-memory'
      }
      'codex' {
        $targetAgent = 'codex'
        $resolvedDir = Join-Path (Join-Path $codexHome 'skills') 'xmemo-memory'
      }
      'openclaw' {
        [Console]::Error.WriteLine('For OpenClaw run: openclaw skills install xmemo')
        exit 1
      }
      default {
        throw "Unknown XMEMO_SKILL_AGENT: $($env:XMEMO_SKILL_AGENT) (expected: claude-code, codex)"
      }
    }
  }
  # Rule c: Auto-detect the calling agent from its documented environment
  elseif ($env:CLAUDECODE) {
    $targetAgent = 'claude-code'
    $resolvedDir = Join-Path (Join-Path $claudeHome 'skills') 'xmemo-memory'
  }
  elseif ($env:CODEX_THREAD_ID -or $env:CODEX_SESSION_ID -or $env:CODEX_HOME) {
    $targetAgent = 'codex'
    $resolvedDir = Join-Path (Join-Path $codexHome 'skills') 'xmemo-memory'
  }
  # Rule d: If exactly one of ~/.claude or ~/.codex exists, use that agent
  elseif ((Test-Path -LiteralPath $claudeHome -PathType Container) -and -not (Test-Path -LiteralPath $codexHome -PathType Container)) {
    $targetAgent = 'claude-code'
    $resolvedDir = Join-Path (Join-Path $claudeHome 'skills') 'xmemo-memory'
  }
  elseif ((Test-Path -LiteralPath $codexHome -PathType Container) -and -not (Test-Path -LiteralPath $claudeHome -PathType Container)) {
    $targetAgent = 'codex'
    $resolvedDir = Join-Path (Join-Path $codexHome 'skills') 'xmemo-memory'
  }
  # Rule e: Otherwise keep ./xmemo-skill but print a clear warning
  else {
    $targetAgent = 'standalone'
    $resolvedDir = 'xmemo-skill'
    $targetWarning = @"
Warning: Installing to ./xmemo-skill. AI agents will not automatically load the skill from this directory.
To install for a specific agent, set XMEMO_SKILL_AGENT=claude-code|codex or XMEMO_SKILL_DIR=<path>, or use:
  npx -y @xmemo/client skill install --client <id>
"@
  }

  return [PSCustomObject]@{
    InstallDir = $resolvedDir
    Agent      = $targetAgent
    Warning    = $targetWarning
    HomeDir    = $homeDir
  }
}

function Test-TrustedRedirectHost([string]$CandidateHost, [string]$BaseHost) {
  $h = $CandidateHost.ToLowerInvariant()
  $b = $BaseHost.ToLowerInvariant()
  return ($h -eq $b) -or ($h -eq 'xmemo.dev') -or $h.EndsWith('.xmemo.dev') -or ($h -eq 'github.com') -or $h.EndsWith('.githubusercontent.com')
}

$targetInfo = Resolve-Target
$installDir = $targetInfo.InstallDir
$agent = $targetInfo.Agent

if ($targetInfo.Warning) {
  [Console]::Error.WriteLine($targetInfo.Warning)
}

if ($env:XMEMO_SKILL_RESOLVE_ONLY -eq '1') {
  Write-Output $installDir
  exit 0
}

$cwdFull = [System.IO.Path]::GetFullPath((Get-Location).ProviderPath)
$homeFull = [System.IO.Path]::GetFullPath($targetInfo.HomeDir)
$expandedInstallDir = if ($installDir -match '^~([/\\]|$)') {
  Join-Path $targetInfo.HomeDir $installDir.Substring(1).TrimStart('/', '\')
} else {
  $installDir
}
$fullTarget = if ([System.IO.Path]::IsPathRooted($expandedInstallDir)) {
  [System.IO.Path]::GetFullPath($expandedInstallDir)
} else {
  [System.IO.Path]::GetFullPath((Join-Path $cwdFull $expandedInstallDir))
}
$rootPath = [System.IO.Path]::GetPathRoot($fullTarget)
$targetWithSep = $fullTarget.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
$cwdWithSep = $cwdFull.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar

if ($fullTarget -eq $rootPath -or $fullTarget -eq $cwdFull -or $fullTarget -eq $homeFull -or $cwdWithSep.StartsWith($targetWithSep, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing unsafe installation destination: $installDir"
}

$baseUrl = if ($env:XMEMO_BASE_URL) { $env:XMEMO_BASE_URL.TrimEnd('/') } else { 'https://xmemo.dev' }
$packageUrl = [Uri]"$baseUrl/v1/skill/package"
if ($packageUrl.Scheme -ne 'https') { throw 'XMemo Skill installer requires an HTTPS XMEMO_BASE_URL.' }
if ($packageUrl.UserInfo) { throw 'XMEMO_BASE_URL must not contain embedded credentials.' }

if (Test-Path -LiteralPath $fullTarget) {
  $existingItem = Get-Item -LiteralPath $fullTarget -Force
  if ($existingItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
    throw "Refusing symbolic link or junction destination: $installDir"
  }
  if ($env:XMEMO_SKILL_FORCE -ne '1') {
    throw "Destination already exists: $installDir (set XMEMO_SKILL_FORCE=1 to replace and back up)"
  }
  if (Test-Path -LiteralPath (Join-Path $fullTarget '.git')) {
    throw "Refusing to overwrite Git repository root: $installDir"
  }
  if ($existingItem.PSIsContainer) {
    $hasSkillMd = Test-Path -LiteralPath (Join-Path $fullTarget 'SKILL.md') -PathType Leaf
    $hasSkillScript = Test-Path -LiteralPath (Join-Path (Join-Path $fullTarget 'scripts') 'xmemo-skill.mjs') -PathType Leaf
    $children = @(Get-ChildItem -LiteralPath $fullTarget -Force)
    if ($children.Count -gt 0 -and -not $hasSkillMd -and -not $hasSkillScript) {
      throw "Refusing to overwrite non-empty non-skill directory: $installDir"
    }
  }
}

$nonce = [System.Guid]::NewGuid().ToString('N')
$tempBase = [System.IO.Path]::GetTempPath()
$tempDir = Join-Path $tempBase "xmemo-skill.$PID.$nonce"

$handler = [System.Net.Http.HttpClientHandler]::new()
$handler.AllowAutoRedirect = $false
$client = [System.Net.Http.HttpClient]::new($handler)
$client.Timeout = [TimeSpan]::FromSeconds(120)
$maxArchiveBytes = 33554432
try {
  $extractDir = Join-Path $tempDir 'extract'
  New-Item -ItemType Directory -Path $tempDir | Out-Null
  New-Item -ItemType Directory -Path $extractDir | Out-Null
  $archivePath = Join-Path $tempDir 'xmemo-skill.tar.gz'

  $uri = $packageUrl
  $downloaded = $false
  for ($redirects = 0; $redirects -lt 6; $redirects++) {
    $response = $client.GetAsync($uri, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    if ([int]$response.StatusCode -ge 300 -and [int]$response.StatusCode -lt 400) {
      if (-not $response.Headers.Location) { throw 'HTTPS redirect is missing a location.' }
      $nextUri = [Uri]::new($uri, $response.Headers.Location)
      $response.Dispose()
      if ($nextUri.Scheme -ne 'https') { throw 'Refusing a non-HTTPS redirect.' }
      if ($nextUri.UserInfo) { throw 'Refusing redirect URL containing embedded credentials.' }
      if (-not (Test-TrustedRedirectHost -CandidateHost $nextUri.Host -BaseHost $packageUrl.Host)) {
        throw "Refusing untrusted redirect host: $($nextUri.Host)"
      }
      $uri = $nextUri
      continue
    }
    if (-not $response.IsSuccessStatusCode) { throw "Download failed: HTTP $([int]$response.StatusCode)" }
    if ($response.Content.Headers.ContentLength -and $response.Content.Headers.ContentLength -gt $maxArchiveBytes) {
      $response.Dispose()
      throw 'Skill archive exceeds 32 MiB safety limit.'
    }
    $stream = [System.IO.File]::Create($archivePath)
    try { $response.Content.CopyToAsync($stream).GetAwaiter().GetResult() } finally { $stream.Dispose(); $response.Dispose() }
    if ((Get-Item -LiteralPath $archivePath).Length -gt $maxArchiveBytes) {
      throw 'Skill archive exceeds 32 MiB safety limit.'
    }
    $downloaded = $true
    break
  }
  if (-not $downloaded) { throw 'Too many redirects.' }

  $sysTar = if ($env:SystemRoot) { Join-Path $env:SystemRoot 'System32\tar.exe' } else { $null }
  $tarCmd = if ($sysTar -and (Test-Path -LiteralPath $sysTar -PathType Leaf)) { $sysTar } elseif (Get-Command 'tar.exe' -ErrorAction SilentlyContinue) { 'tar.exe' } else { 'tar' }
  $tarListing = @(& $tarCmd -tvf $archivePath)
  if ($LASTEXITCODE -ne 0) { throw 'Archive inspection failed.' }
  foreach ($line in $tarListing) {
    if ($line -match '^[lhbcps]') {
      throw 'Archive contains disallowed symbolic links, hardlinks, or device entries.'
    }
  }
  $tarNames = @(& $tarCmd -tf $archivePath)
  if ($LASTEXITCODE -ne 0) { throw 'Archive path listing failed.' }
  foreach ($entryName in $tarNames) {
    if ($entryName -match '(^[/\\]|^[A-Za-z]:|(^|[/\\])\.\.([/\\]|$))') {
      throw "Archive contains unsafe path traversal entry: $entryName"
    }
  }
  & $tarCmd -xzf $archivePath -C $extractDir
  if ($LASTEXITCODE -ne 0) { throw 'Archive extraction failed.' }

  $reparseEntries = @(Get-ChildItem -LiteralPath $extractDir -Recurse -Force | Where-Object { $_.Attributes -band [System.IO.FileAttributes]::ReparsePoint })
  if ($reparseEntries.Count -gt 0) {
    throw 'Archive contains disallowed symbolic links or reparse points.'
  }

  $scriptCheck = Join-Path $extractDir 'scripts\xmemo-skill.mjs'
  if (-not (Test-Path -LiteralPath $scriptCheck -PathType Leaf)) {
    throw 'Archive does not contain xmemo-skill.'
  }

  if (Test-Path -LiteralPath $fullTarget) {
    $backupAgent = if ($agent) { $agent } else { 'standalone' }
    $backupDir = Join-Path (Join-Path (Join-Path $targetInfo.HomeDir '.xmemo') 'backups') (Join-Path 'skills' $backupAgent)
    $timestamp = "$(Get-Date -Format 'yyyyMMddHHmmss')-$PID-$($nonce.Substring(0, 6))"
    $leafName = Split-Path -Leaf $fullTarget
    $backupPath = Join-Path $backupDir "$leafName-$timestamp"
    if (-not (Test-Path -LiteralPath $backupDir)) {
      New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
    }
    Move-Item -LiteralPath $fullTarget -Destination $backupPath
    Write-Output "Backed up existing installation to $backupPath"
  }

  $parentDir = Split-Path -Parent $fullTarget
  if ($parentDir -and -not (Test-Path -LiteralPath $parentDir)) {
    New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
  }
  $destStaging = Join-Path $parentDir ".xmemo-staging-$nonce"
  try {
    Move-Item -LiteralPath $extractDir -Destination $fullTarget
  } catch {
    Copy-Item -LiteralPath $extractDir -Destination $destStaging -Recurse
    Move-Item -LiteralPath $destStaging -Destination $fullTarget
  } finally {
    if (Test-Path -LiteralPath $destStaging) {
      Remove-Item -LiteralPath $destStaging -Recurse -Force -ErrorAction SilentlyContinue
    }
  }

  $absInstallDir = (Get-Item -LiteralPath $fullTarget).FullName
  $doctorScript = Join-Path $absInstallDir 'scripts\xmemo-skill.mjs'
  if (-not (Test-Path -LiteralPath $doctorScript -PathType Leaf)) {
    throw "Installation verification failed: missing $doctorScript"
  }

  Write-Output "Installed XMemo Skill to $absInstallDir"
  Write-Output ""
  Write-Output "To verify the installation:"
  Write-Output "  node `"$doctorScript`" doctor --anonymous"
  Write-Output ""
  Write-Output "Restart or reload your agent to pick up the skill."
} finally {
  $client.Dispose()
  if (Test-Path -LiteralPath $tempDir) { Remove-Item -LiteralPath $tempDir -Recurse -Force -ErrorAction SilentlyContinue }
}
