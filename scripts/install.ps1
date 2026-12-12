# Installs mcpos.exe for Windows (x64; Windows on Arm runs it too) from a GitHub release.
#
#   irm https://raw.githubusercontent.com/PatchBowl/mcpos/main/scripts/install.ps1 | iex
#
# Options, as environment variables:
#   MCPOS_VERSION      a release such as 0.1.0 (default: the latest release)
#   MCPOS_INSTALL_DIR  where to put mcpos.exe (default: %LOCALAPPDATA%\Programs\mcpos)
#
# The download is checked against the release's SHA256SUMS before it is
# installed. The install folder is added to your user PATH if it is missing.
# Everything runs in a script block so `iex` leaves your session's settings alone.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  # Windows PowerShell 5.1 may not offer TLS 1.2 by default; GitHub requires it.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $repo = 'PatchBowl/mcpos'
  $file = 'mcpos-windows-x64.exe'
  $installDir = if ($env:MCPOS_INSTALL_DIR) { $env:MCPOS_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\mcpos' }
  $base = if ($env:MCPOS_VERSION) {
    "https://github.com/$repo/releases/download/v$($env:MCPOS_VERSION.TrimStart('v'))"
  } else {
    "https://github.com/$repo/releases/latest/download"
  }

  $work = Join-Path ([IO.Path]::GetTempPath()) ("mcpos-" + [Guid]::NewGuid())
  New-Item -ItemType Directory -Path $work | Out-Null
  try {
    Write-Host "Downloading $file..."
    Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile (Join-Path $work $file)
    Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile (Join-Path $work 'SHA256SUMS')

    $line = Get-Content (Join-Path $work 'SHA256SUMS') | Where-Object { ($_ -split '\s+')[1] -eq $file }
    if (-not $line) { throw "SHA256SUMS has no entry for $file" }
    $expected = ($line -split '\s+')[0].ToLowerInvariant()
    $actual = (Get-FileHash -Algorithm SHA256 (Join-Path $work $file)).Hash.ToLowerInvariant()
    if ($expected -ne $actual) {
      throw "checksum mismatch for ${file}: expected $expected, got $actual. Nothing was installed."
    }

    New-Item -ItemType Directory -Force -Path $installDir | Out-Null
    $target = Join-Path $installDir 'mcpos.exe'
    Move-Item -Force (Join-Path $work $file) $target
    Write-Host "Installed $(& $target --version) to $target"
  } finally {
    Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
  }

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (($userPath -split ';') -contains $installDir)) {
    $newPath = if ($userPath) { "$userPath;$installDir" } else { $installDir }
    [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
    Write-Host "Added $installDir to your user PATH. Open a new terminal to use mcpos."
  }
  Write-Host ''
  Write-Host "Next: mcpos serve (keep it running), then mcpos ui. See https://github.com/$repo#readme"
}
