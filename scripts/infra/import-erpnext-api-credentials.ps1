<#
.SYNOPSIS
Imports a minimal ERPNext service-identity handoff file into this machine's .env.
.DESCRIPTION
The Adapter authenticates against ERPNext with the API key and secret that the
Frappe stack provisioned onto the service identity user. A split deployment
needs the same ERPNEXT_SITE, ERPNEXT_API_KEY and ERPNEXT_API_SECRET values on
both machines.

The source file should be created on the Frappe machine with
export-erpnext-api-credentials.ps1. It contains only those three variables,
not the full .env and not unrelated database, Administrator, JWT, or Kong secrets.

Values are read from and written to files only. Secret values are never passed
on the command line, printed, or written to logs. The report shows the site name
and the lengths of the two secrets.
#>
param(
    # The minimal transfer file created by export-erpnext-api-credentials.ps1.
    [Parameter(Mandatory = $true)][string]$FromEnvFile,
    # The .env file to write the credentials into. Defaults to this repository's .env.
    [string]$ToEnvFile = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Test-Path -LiteralPath $FromEnvFile)) {
    throw "The source .env file does not exist: $FromEnvFile"
}
$sourcePath = (Resolve-Path -LiteralPath $FromEnvFile).Path

if (-not $ToEnvFile) {
    $ToEnvFile = Get-EnvFilePath -RepoRoot $repoRoot
}
if (-not (Test-Path -LiteralPath $ToEnvFile)) {
    throw "The target .env file does not exist: $ToEnvFile. Create it with scripts/infra/new-dev-env.ps1 first."
}
$targetPath = (Resolve-Path -LiteralPath $ToEnvFile).Path

if ($sourcePath -eq $targetPath) {
    throw 'The source and the target .env file are the same file. Nothing to copy.'
}

$source = Read-EnvFile -Path $sourcePath
$handoffVariables = @('ERPNEXT_SITE', 'ERPNEXT_API_KEY', 'ERPNEXT_API_SECRET')

$missing = @()
foreach ($name in $handoffVariables) {
    if (-not $source.Contains($name)) {
        $missing += $name
        continue
    }
    $value = [string]$source[$name]
    if (Test-IsPlaceholderValue -Value $value) {
        $missing += "$name (placeholder value)"
    }
}
if ($missing.Count -gt 0) {
    throw "The source .env file does not carry usable credentials: $($missing -join ', ')."
}

$target = Read-EnvFile -Path $targetPath
$targetLines = [System.Collections.Generic.List[string]]::new()
foreach ($line in Get-Content -LiteralPath $targetPath) {
    $trimmed = $line.Trim()
    $name = ''
    if ($trimmed -and -not $trimmed.StartsWith('#')) {
        $separator = $trimmed.IndexOf('=')
        if ($separator -gt 0) {
            $name = $trimmed.Substring(0, $separator).Trim()
        }
    }
    if ($name -in $handoffVariables) {
        # Replaced below with the source value; the comment is kept so that the
        # purpose of the line stays visible.
        $comment = ''
        if ($line -match '^(?<key>[A-Z0-9_]+)=(?<value>.*?)\s+#\s*(?<comment>.*)$') {
            $comment = " # $($Matches['comment'])"
        }
        $targetLines.Add("$name=$($source[$name])$comment")
    }
    else {
        $targetLines.Add($line)
    }
}

foreach ($name in $handoffVariables) {
    $present = $targetLines | Where-Object { $_ -match "^(?<key>[A-Z0-9_]+)=" -and $Matches['key'] -eq $name }
    if (-not $present) {
        $targetLines.Add("$name=$($source[$name])")
    }
}

$backupPath = "$targetPath.bak.$(Get-Date -Format 'yyyyMMdd-HHmmss')"
if (Test-Path -LiteralPath $backupPath) {
    throw "The timestamped backup path already exists: $backupPath. Stop rather than overwrite it."
}
Copy-Item -LiteralPath $targetPath -Destination $backupPath
[System.IO.File]::WriteAllLines($targetPath, $targetLines, (New-Object System.Text.UTF8Encoding($false)))

Write-Output "Copied the ERPNext API credentials into $targetPath"
Write-Output "A copy of the previous file was kept at $backupPath"
foreach ($name in $handoffVariables) {
    if ($name -eq 'ERPNEXT_SITE') {
        Write-Output ("  {0}: {1}" -f $name, [string]$source[$name])
    }
    else {
        # Secret values are never shown; only their lengths are reported.
        Write-Output ("  {0}: {1} characters" -f $name, ([string]$source[$name]).Length)
    }
}
Write-Output ''
Write-Output 'Next: from the Laptop C .env, verify the remote Frappe URL and API credentials,'
Write-Output 'set CH_INFRASTRUCTURE_ONLY=false, then run scripts/infra/up-application.ps1.'
