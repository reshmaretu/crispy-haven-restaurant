param(
    # Report what the seed would do without writing anything.
    [switch]$WhatIf
)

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

$seedScript = Join-Path $repoRoot 'scripts\shared-live-seed.py'
$catalog = Join-Path $repoRoot 'docs\product-catalog.csv'
$images = Join-Path $repoRoot 'docs\item-images'

foreach ($required in @($seedScript, $catalog, $images)) {
    if (-not (Test-Path -LiteralPath $required)) {
        throw "Required seed input is missing: $required"
    }
}

$site = Get-FrappeSiteName -EnvPath $envPath
$composeArgs = Get-BackendComposeArgs -RepoRoot $repoRoot -ScriptRoot $PSScriptRoot -EnvFile $envPath

# The seed module is copied into the installed app package so that
# "bench execute crispy_haven.shared_live_catalog.seed_shared_live_catalog" can
# reach it. It is removed again afterwards so the container keeps no leftover file.
$modulePath = '/home/frappe/frappe-bench/apps/crispy_haven/crispy_haven/shared_live_catalog.py'

Push-Location $repoRoot
try {
    Write-Output 'Copying the operational seed and its catalog into the Frappe backend...'
    & docker @composeArgs cp $seedScript "backend:$modulePath"
    Assert-LastExitCode -Message 'Could not copy the operational seed into the Frappe backend.'
    & docker @composeArgs cp $catalog 'backend:/tmp/product-catalog.csv'
    Assert-LastExitCode -Message 'Could not copy the product catalog into the Frappe backend.'
    & docker @composeArgs cp $images 'backend:/tmp/item-images'
    Assert-LastExitCode -Message 'Could not copy the item images into the Frappe backend.'

    if ($WhatIf) {
        Write-Output 'WhatIf was requested; the seed was not executed.'
        return
    }

    Write-Output 'Running the operational catalog seed...'
    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.shared_live_catalog.seed_shared_live_catalog') `
        -FailureMessage 'The operational catalog seed failed.'

    Write-Output 'Removing the temporary seed module from the container...'
    & docker @composeArgs exec -T --user 0 backend rm -f $modulePath
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not remove the temporary seed module from the Frappe backend.'
    }
}
finally {
    Pop-Location
}
