$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'common.ps1')

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $repoRoot
try {
    . (Join-Path $PSScriptRoot 'frappe-compose.ps1')
    $composeArgs = Get-FrappeComposeArgs -RepoRoot $repoRoot
    & docker @composeArgs down
    if ($LASTEXITCODE -ne 0) {
        throw 'Frappe infrastructure stack failed to stop.'
    }
}
finally {
    Pop-Location
}
