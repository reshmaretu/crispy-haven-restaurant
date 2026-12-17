$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'common.ps1')

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $repoRoot
try {
    docker compose --project-name crispy-haven-application --project-directory $repoRoot --env-file .env -f dev-backend/infrastructure/compose/application.yaml down
    if ($LASTEXITCODE -ne 0) {
        throw 'Application infrastructure stack failed to stop.'
    }
}
finally {
    Pop-Location
}
