<#
.SYNOPSIS
Exports only the ERPNext site identifier and Adapter API credential pair for a split-machine handoff.
.DESCRIPTION
Creates a small ignored transfer file containing ERPNEXT_SITE, ERPNEXT_API_KEY
and ERPNEXT_API_SECRET. It does not copy the source .env or disclose secret values.
Transfer the file to the Kong/Adapter machine using a trusted private method,
import it there, then delete the transfer copy.
#>
param(
    # Defaults to the repository root .env; override only for controlled testing.
    [string]$SourceEnvFile = '',
    [string]$OutputFile = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not $SourceEnvFile) {
    $SourceEnvFile = Get-EnvFilePath -RepoRoot $repoRoot
}
if (-not (Test-Path -LiteralPath $SourceEnvFile)) {
    throw "The source environment file does not exist: $SourceEnvFile"
}
$sourcePath = (Resolve-Path -LiteralPath $SourceEnvFile).Path

if (-not $OutputFile) {
    $OutputFile = Join-Path $repoRoot '.env.adapter-credentials'
}
if (-not [System.IO.Path]::IsPathRooted($OutputFile)) {
    $OutputFile = Join-Path $repoRoot $OutputFile
}
$OutputFile = [System.IO.Path]::GetFullPath($OutputFile)
if ($OutputFile -eq $sourcePath) {
    throw 'The source and output files must be different.'
}
$parent = Split-Path -Parent $OutputFile
if (-not (Test-Path -LiteralPath $parent)) {
    throw "The output directory does not exist: $parent"
}
if (Test-Path -LiteralPath $OutputFile) {
    throw "The credential transfer file already exists and was not overwritten: $OutputFile"
}

$source = Read-EnvFile -Path $sourcePath
$required = @('ERPNEXT_SITE', 'ERPNEXT_API_KEY', 'ERPNEXT_API_SECRET')
$missing = @()
foreach ($name in $required) {
    if (-not $source.Contains($name) -or (Test-IsPlaceholderValue -Value ([string]$source[$name]))) {
        $missing += $name
    }
}
if ($missing.Count -gt 0) {
    throw "The source file does not contain usable values for: $($missing -join ', ')."
}

$lines = @(
    "ERPNEXT_SITE=$($source['ERPNEXT_SITE'])"
    "ERPNEXT_API_KEY=$($source['ERPNEXT_API_KEY'])"
    "ERPNEXT_API_SECRET=$($source['ERPNEXT_API_SECRET'])"
)
[System.IO.File]::WriteAllLines($OutputFile, $lines, (New-Object System.Text.UTF8Encoding($false)))

Write-Output "Created the minimal Adapter credential transfer file: $OutputFile"
Write-Output "ERPNEXT_SITE: $($source['ERPNEXT_SITE'])"
Write-Output ("ERPNEXT_API_KEY: {0} characters" -f ([string]$source['ERPNEXT_API_KEY']).Length)
Write-Output ("ERPNEXT_API_SECRET: {0} characters" -f ([string]$source['ERPNEXT_API_SECRET']).Length)
Write-Output 'Transfer this file privately to Laptop C, import it with import-erpnext-api-credentials.ps1, then delete the transfer copy.'
