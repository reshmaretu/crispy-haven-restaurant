<#
.SYNOPSIS
Copies the ERPNext API credentials from another .env file into this machine's .env.
.DESCRIPTION
The Adapter authenticates against ERPNext with the API key and secret that the
Frappe stack provisioned onto the service identity user. When both stacks run on
the same machine they share one .env and nothing has to be copied.

When the stacks run on two different machines - for example a three-laptop demo
where one laptop hosts Frappe and another hosts Kong and the Adapter - the two
.env files must carry the same ERPNEXT_API_KEY and ERPNEXT_API_SECRET values.
This script copies those two lines from one .env file into another.

The credentials are read from and written to files only. They are never passed
on the command line, never printed and never written to a log. The report names
the variables and their lengths, nothing else.

The values are written before the Frappe stack has provisioned the service
identity on this machine, run the copy first and then deploy the Frappe stack,
so both sides end up with the same pair.
#>
param(
    # The .env file to copy the credentials from. Must be a path to a .env file.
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
$credentials = @('ERPNEXT_API_KEY', 'ERPNEXT_API_SECRET')

$missing = @()
foreach ($name in $credentials) {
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
    if ($name -in $credentials) {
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

foreach ($name in $credentials) {
    $present = $targetLines | Where-Object { $_ -match "^(?<key>[A-Z0-9_]+)=" -and $Matches['key'] -eq $name }
    if (-not $present) {
        $targetLines.Add("$name=$($source[$name])")
    }
}

$backupPath = "$targetPath.bak"
Copy-Item -LiteralPath $targetPath -Destination $backupPath -Force
[System.IO.File]::WriteAllLines($targetPath, $targetLines, (New-Object System.Text.UTF8Encoding($false)))

Write-Output "Copied the ERPNext API credentials into $targetPath"
Write-Output "A copy of the previous file was kept at $backupPath"
foreach ($name in $credentials) {
    # The value is never shown; only the length, so that a mismatched copy is
    # visible without exposing the secret.
    Write-Output ("  {0}: {1} characters" -f $name, ([string]$source[$name]).Length)
}
Write-Output ''
Write-Output 'Next: deploy the Frappe stack on this machine so that the service identity is'
Write-Output 'provisioned with these same credentials, then deploy the application stack.'
