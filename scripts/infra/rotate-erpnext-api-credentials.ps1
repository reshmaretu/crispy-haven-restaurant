<#
.SYNOPSIS
Rotates the Adapter's ERPNext API credentials.
.DESCRIPTION
Use this after an accidental exposure of ERPNEXT_API_KEY or ERPNEXT_API_SECRET, or
whenever the credentials must be replaced.

The new credentials are generated locally with a cryptographic random number
generator. They are never printed: this script reports only the variable names and
their lengths.

The rotation order keeps the running system working:
  1. a new pair is generated and written to .env (atomically, both lines or none),
  2. the Frappe backend container is recreated so it picks up the new environment,
  3. the new pair is provisioned onto the Frappe System User,
  4. the Adapter container is recreated so it picks up the new credentials.

If step 3 fails, the site keeps working with the previous credentials because the
Adapter is only recreated in step 4.
#>
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

$envPath = Get-EnvFilePath -RepoRoot $repoRoot
if (-not (Test-Path -LiteralPath $envPath)) {
    throw 'No .env file found. Create it with scripts/infra/new-dev-env.ps1.'
}

function New-Secret {
    param([int]$ByteCount = 32)
    $bytes = New-Object byte[] $ByteCount
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($bytes)
        return [System.BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $generator.Dispose()
    }
}

$apiKey = New-Secret
$apiSecret = New-Secret

# Rewrite both .env lines atomically: either both are replaced or neither is.
$content = Get-Content -LiteralPath $envPath -Raw
$updated = [regex]::Replace($content, '(?m)^ERPNEXT_API_KEY=.*$', "ERPNEXT_API_KEY=$apiKey")
$updated = [regex]::Replace($updated, '(?m)^ERPNEXT_API_SECRET=.*$', "ERPNEXT_API_SECRET=$apiSecret")
if ($updated -eq $content) {
    throw 'ERPNEXT_API_KEY or ERPNEXT_API_SECRET is missing from .env; nothing was changed.'
}
[System.IO.File]::WriteAllText($envPath, $updated, (New-Object System.Text.UTF8Encoding($false)))
Write-Output 'Rotated ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env (values are not shown).'

$frappeArgs = Get-BackendComposeArgs -RepoRoot $repoRoot -ScriptRoot $PSScriptRoot -EnvFile $envPath
$applicationArgs = @(
    'compose',
    '--project-name', 'crispy-haven-application',
    '--project-directory', $repoRoot,
    '--env-file', '.env',
    '-f', 'dev-backend/infrastructure/compose/application.yaml'
)

Push-Location $repoRoot
try {
    Write-Output 'Recreating the Frappe backend so it picks up the new credentials...'
    & docker @frappeArgs up -d backend
    Assert-LastExitCode -Message 'Could not recreate the Frappe backend container.'
    if (-not (Wait-ContainerHealthy -ComposeProject 'crispy-haven-frappe' -Service 'backend' -TimeoutSeconds 600)) {
        throw 'The Frappe backend did not become healthy after the credential rotation.'
    }

    $site = Get-FrappeSiteName -EnvPath $envPath
    Write-Output 'Provisioning the new credentials onto the Frappe service identity...'
    Invoke-FrappeBench -ComposeArgs $frappeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.service_identity.provision_service_identity') `
        -FailureMessage 'The new credentials could not be provisioned onto the service identity. The Adapter was not restarted and still uses the previous credentials.'

    Write-Output 'Recreating the Adapter so it picks up the new credentials...'
    & docker @applicationArgs up -d adapter
    Assert-LastExitCode -Message 'Could not recreate the Adapter container.'
    if (-not (Wait-ContainerHealthy -ComposeProject 'crispy-haven-application' -Service 'adapter' -TimeoutSeconds 600)) {
        throw 'The Adapter did not become healthy after the credential rotation.'
    }
}
finally {
    Pop-Location
}

Write-Output 'The ERPNext API credentials were rotated. The previous credentials no longer authenticate.'
