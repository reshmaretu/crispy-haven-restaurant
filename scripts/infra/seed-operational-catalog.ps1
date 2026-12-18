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

# The seed module and its inputs are temporary container files. They are
# removed in finally, including after a failed seed or a partial copy.
$modulePath = '/home/frappe/frappe-bench/apps/crispy_haven/crispy_haven/shared_live_catalog.py'

if ($WhatIf) {
    Write-Output 'WhatIf: no files will be copied and no containers will be changed.'
    Write-Output "Would seed site: $site"
    Write-Output "Would use catalog: $catalog"
    Write-Output "Would use item images from: $images"
    return
}

$temporaryFilesMayExist = $false
Push-Location $repoRoot
try {
    Write-Output 'Copying the operational seed and its catalog into the Frappe backend...'
    $temporaryFilesMayExist = $true
    & docker @composeArgs cp $seedScript "backend:$modulePath"
    Assert-LastExitCode -Message 'Could not copy the operational seed into the Frappe backend.'
    & docker @composeArgs cp $catalog 'backend:/tmp/product-catalog.csv'
    Assert-LastExitCode -Message 'Could not copy the product catalog into the Frappe backend.'
    & docker @composeArgs cp $images 'backend:/tmp/item-images'
    Assert-LastExitCode -Message 'Could not copy the item images into the Frappe backend.'

    Write-Output 'Running the operational catalog seed...'
    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.shared_live_catalog.seed_shared_live_catalog') `
        -FailureMessage 'The operational catalog seed failed.'
}
finally {
    if ($temporaryFilesMayExist) {
        Write-Output 'Removing temporary seed files from the Frappe backend...'
        & docker @composeArgs exec -T --user 0 backend sh -c "rm -f '$modulePath' /tmp/product-catalog.csv && rm -rf /tmp/item-images"
        if ($LASTEXITCODE -ne 0) {
            Write-Warning 'Temporary seed-file cleanup failed. Inspect the backend container for the temporary module, /tmp/product-catalog.csv, and /tmp/item-images.'
        }
    }
    Pop-Location
}
