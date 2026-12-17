function Get-FrappeComposeArgs {
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [string]$ProjectName = 'crispy-haven-frappe',
        [string]$EnvFile
    )

    if (-not $EnvFile) {
        $EnvFile = Join-Path $RepoRoot '.env'
    }

    return @(
        'compose',
        '--project-name', $ProjectName,
        '--project-directory', $RepoRoot,
        '--env-file', $EnvFile,
        '-f', (Join-Path $RepoRoot 'dev-backend\infrastructure\frappe\frappe_docker\compose.yaml'),
        '-f', (Join-Path $RepoRoot 'dev-backend\infrastructure\frappe\frappe_docker\overrides\compose.mariadb.yaml'),
        '-f', (Join-Path $RepoRoot 'dev-backend\infrastructure\frappe\frappe_docker\overrides\compose.redis.yaml'),
        '-f', (Join-Path $RepoRoot 'dev-backend\infrastructure\compose\frappe.override.yaml')
    )
}
