<#
.SYNOPSIS
The ordered fresh-clone deployment entry point for Crispy Haven.
.DESCRIPTION
Runs the complete deployment in the documented order:

  1. verify the pinned submodules
  2. create .env when it does not exist yet
  3. start and provision the Frappe / ERPNext / HRMS stack
  4. seed the operational stock and master data
  5. start the Kong and Adapter stack
  6. verify the whole deployment

The script is idempotent: running it again on an already deployed site re-uses the
existing records and creates no duplicates.

Acceptance criterion 4: every stage aborts the sequence on failure. A failed
readiness check, migration, seed or authentication test prevents the next stage from
running.
#>
param(
    # Do not create .env when it is missing.
    [switch]$NoEnvCreation,
    # Do not run the operational catalog seed.
    [switch]$SkipSeed,
    # Also assert that the rerun did not create duplicate records.
    [switch]$CheckDuplicates,
    # Start the Kong/Adapter stack first. It remains in infrastructure-only mode
    # until ERPNext is deployed and CH_INFRASTRUCTURE_ONLY=false is configured.
    [switch]$ApplicationFirst
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

$envPath = Get-EnvFilePath -RepoRoot $repoRoot

Write-Output '=============================================='
Write-Output ' Crispy Haven - fresh-clone deployment'
Write-Output '=============================================='

Write-Output ''
Write-Output '== Step 1/6: verifying the pinned submodules =='
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'verify-submodules.ps1') `
    -Parameters @{ Init = $true } `
    -FailureMessage 'Submodule verification failed. A fresh clone must not proceed with missing source dependencies.'

Write-Output ''
Write-Output '== Step 2/6: preparing the environment =='
if (-not (Test-Path -LiteralPath $envPath)) {
    if ($NoEnvCreation) {
        throw 'No .env file found and -NoEnvCreation was supplied. Create it with scripts/infra/new-dev-env.ps1.'
    }
    Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'new-dev-env.ps1') `
        -FailureMessage 'Could not create the local .env file.'
}
else {
    Write-Output 'A local .env already exists; it was not overwritten.'
}
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'validate-env.ps1') `
    -Parameters @{ Scope = 'All' } `
    -FailureMessage 'Environment validation failed.'

Write-Output ''
if ($ApplicationFirst) {
    if (-not (Test-InfrastructureOnly -EnvPath $envPath)) {
        throw 'Application-first deployment requires CH_INFRASTRUCTURE_ONLY=true until ERPNext is deployed. Set it in .env, run the application-first deployment, then set it to false and re-run.'
    }
    Write-Output ''
    Write-Output '== Application-first: deploying Kong and the Adapter =='
    Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'up-application.ps1') `
        -FailureMessage 'The Kong and Adapter stack failed to deploy.'
}

Write-Output '== Step 3/6: deploying Frappe, ERPNext and HRMS =='
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'up-frappe.ps1') `
    -FailureMessage 'The Frappe stack failed to deploy.'

Write-Output ''
if ($SkipSeed) {
    Write-Output '== Step 4/6: seeding the operational catalog (skipped) =='
}
else {
    Write-Output '== Step 4/6: seeding the operational stock and master data =='
    Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'seed-operational-catalog.ps1') `
        -FailureMessage 'The operational catalog seed failed.'
}

Write-Output ''
if (-not $ApplicationFirst) {
    Write-Output '== Step 5/6: deploying Kong and the Adapter =='
    Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'up-application.ps1') `
        -FailureMessage 'The Kong and Adapter stack failed to deploy.'
}
else {
    Write-Output '== Application-first: rechecking Kong and the Adapter after ERPNext =='
    Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'up-application.ps1') `
        -FailureMessage 'The Kong and Adapter stack failed after ERPNext was deployed.'
}

Write-Output ''
Write-Output '== Step 6/6: verifying the deployment =='
$verifyArgs = @{}
if ($CheckDuplicates) {
    $verifyArgs['CheckDuplicates'] = $true
}
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'verify-deployment.ps1') `
    -Parameters $verifyArgs `
    -FailureMessage 'Deployment verification failed.'

Write-Output ''
Write-Output '=============================================='
Write-Output ' Deployment complete.'
Write-Output '=============================================='
