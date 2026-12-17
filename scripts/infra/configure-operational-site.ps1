$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

$envPath = Get-EnvFilePath -RepoRoot $repoRoot
if (-not (Test-Path -LiteralPath $envPath)) {
    throw 'Create .env first with scripts/infra/new-dev-env.ps1.'
}

Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'validate-env.ps1') `
    -Parameters @{ Scope = 'Frappe' } `
    -FailureMessage 'Environment validation failed.'

$site = Get-FrappeSiteName -EnvPath $envPath

$composeArgs = Get-BackendComposeArgs -RepoRoot $repoRoot -ScriptRoot $PSScriptRoot -EnvFile $envPath
Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
    -BenchArguments @('execute', 'crispy_haven.site_setup.configure_operational_site') `
    -FailureMessage 'The operational warehouse or site timezone could not be configured.'
