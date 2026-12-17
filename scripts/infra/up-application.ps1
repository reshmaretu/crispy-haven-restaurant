$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

$envPath = Get-EnvFilePath -RepoRoot $repoRoot
if (-not (Test-Path -LiteralPath $envPath)) {
    throw 'Create .env first with scripts/infra/new-dev-env.ps1.'
}

Write-Output '== Stage 1/5: validating the environment =='
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'validate-env.ps1') `
    -Parameters @{ Scope = 'Application' } `
    -FailureMessage 'Environment validation failed.'

Write-Output '== Stage 2/5: ensuring the cross-stack Docker network =='
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'ensure-integration-network.ps1') `
    -FailureMessage 'Could not ensure the cross-stack Docker network.'

$composeArgs = @(
    'compose',
    '--project-name', 'crispy-haven-application',
    '--project-directory', $repoRoot,
    '--env-file', '.env',
    '-f', 'dev-backend/infrastructure/compose/application.yaml'
)

# In infrastructure-only mode every /api/v1 business route answers 503 and the
# Adapter does not need to reach ERPNext. This is what makes the application
# stack deployable on a machine that does not run the Frappe stack, and before
# the Frappe stack has been deployed at all - so the two stacks can be installed
# and deployed in either order, on either machine.
$infrastructureOnly = Test-InfrastructureOnly -EnvPath $envPath
$erpnextUrl = Get-EnvValue -Path $envPath -Name 'ERPNEXT_URL' -Default 'http://frappe-backend:8000'

Push-Location $repoRoot
try {
    Write-Output '== Stage 3/5: starting the Kong and Adapter stack =='
    & docker @composeArgs up -d --build
    Assert-LastExitCode -Message 'Application infrastructure stack failed to start.'

    $migrationExit = Wait-ContainerExit -ComposeProject 'crispy-haven-application' -Service 'kong-migrations' -TimeoutSeconds 600
    if ($null -eq $migrationExit) {
        throw 'The kong-migrations container did not finish within the timeout.'
    }
    if ($migrationExit -ne 0) {
        & docker @composeArgs logs --tail 60 kong-migrations
        throw "The kong-migrations container failed with exit code $migrationExit."
    }

    foreach ($service in @('kong-database', 'operational-redis', 'kong', 'adapter')) {
        if (-not (Wait-ContainerHealthy -ComposeProject 'crispy-haven-application' -Service $service -TimeoutSeconds 600)) {
            & docker @composeArgs logs --tail 60 $service
            throw "The $service service did not become healthy within the timeout."
        }
        Write-Output "$service is healthy."
    }

    Write-Output '== Stage 4/5: importing the Kong route configuration =='
    Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'import-kong-config.ps1') `
        -FailureMessage 'Kong route configuration import failed.'

    # The Adapter's /ready endpoint verifies both the operational Redis and an
    # authenticated ERPNext call with the service identity credentials.
    #
    # When the business APIs are enabled this check is mandatory: without it the
    # Adapter would accept requests it cannot serve. When the business APIs are
    # disabled the check is advisory - the Adapter answers 503 for every
    # /api/v1 route anyway - so an unreachable ERPNext is reported as deferred
    # instead of failing the deployment. That is what allows this stack to be
    # deployed first, or on a machine that never runs Frappe.
    Write-Output '== Stage 5/5: verifying the Adapter against ERPNext =='
    if ($infrastructureOnly) {
        Write-Output 'Business APIs are disabled (CH_INFRASTRUCTURE_ONLY=true); the ERPNext check is advisory.'
    }
    else {
        Write-Output 'Business APIs are enabled (CH_INFRASTRUCTURE_ONLY=false); the ERPNext check is mandatory.'
    }

    $maxAttempts = if ($infrastructureOnly) { 6 } else { 30 }
    $readyOk = $false
    for ($attempt = 0; $attempt -lt $maxAttempts; $attempt++) {
        $readyOutput = & docker @composeArgs exec -T adapter node -e "fetch('http://127.0.0.1:3000/ready').then(async (r) => { console.log(r.status + ' ' + await r.text()); process.exit(r.ok ? 0 : 1); }).catch((e) => { console.error(String(e)); process.exit(1); })" 2>&1
        $readyExit = $LASTEXITCODE
        $readyOutput | ForEach-Object { Write-Output $_ }
        if ($readyExit -eq 0) {
            $readyOk = $true
            break
        }
        Start-Sleep -Seconds 5
    }

    if ($readyOk) {
        Write-Output 'The Adapter reached ERPNext and authenticated with the service identity.'
    }
    else {
        & docker @composeArgs logs --tail 60 adapter
        if ($infrastructureOnly) {
            Write-Output ''
            Write-Output "DEFERRED: the Adapter could not reach ERPNext at $erpnextUrl."
            Write-Output 'This is expected while the business APIs are disabled, and when the Frappe stack'
            Write-Output 'runs on another machine or has not been deployed yet. The stack is deployed.'
            Write-Output ''
            Write-Output 'To enable the business APIs later:'
            Write-Output '  1. deploy the Frappe stack on the machine that hosts ERPNext'
            Write-Output '  2. set ERPNEXT_URL and ERPNEXT_FRONTEND_URL to that machine''s address'
            Write-Output '  3. set APPROVED_IMAGE_PROXY_HOSTNAMES to that address'
            Write-Output '  4. make sure ERPNEXT_API_KEY and ERPNEXT_API_SECRET match the values the'
            Write-Output '     Frappe stack provisioned on the service identity'
            Write-Output '  5. set CH_INFRASTRUCTURE_ONLY=false in .env'
            Write-Output '  6. re-run scripts/infra/up-application.ps1'
        }
        else {
            throw 'The Adapter could not authenticate against ERPNext with the provisioned service identity.'
        }
    }
}
finally {
    Pop-Location
}

Write-Output ''
Write-Output 'The Kong and Adapter stack is ready.'
$proxyPort = Get-EnvValue -Path $envPath -Name 'KONG_PROXY_HOST_PORT' -Default '8003'
$proxyBind = Get-BindAddress -EnvPath $envPath -Name 'KONG_PROXY_BIND_ADDRESS' -Default '127.0.0.1'
$proxyHost = if (Test-IsLoopbackBindAddress -Address $proxyBind) { 'localhost' } else { $proxyBind }
Write-Output "Kong proxy: http://${proxyHost}:$proxyPort"
if ($infrastructureOnly) {
    Write-Output 'Business APIs are disabled. Every /api/v1 route answers 503 until CH_INFRASTRUCTURE_ONLY=false.'
}
