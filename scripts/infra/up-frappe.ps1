param(
    # Skip the readiness wait and the provisioning steps. Only useful for
    # diagnostics; the documented deployment never uses it.
    [switch]$SkipProvisioning
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

$envPath = Get-EnvFilePath -RepoRoot $repoRoot
if (-not (Test-Path -LiteralPath $envPath)) {
    throw 'Create .env first with scripts/infra/new-dev-env.ps1.'
}

Write-Output '== Stage 1/9: validating the Frappe environment =='
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'validate-env.ps1') `
    -Parameters @{ Scope = 'Frappe' } `
    -FailureMessage 'Environment validation failed.'

Write-Output '== Stage 2/9: verifying the pinned submodules =='
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'verify-submodules.ps1') `
    -Parameters @{ Init = $true } `
    -FailureMessage 'Submodule verification failed.'

Write-Output '== Stage 3/9: ensuring the cross-stack Docker network =='
Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'ensure-integration-network.ps1') `
    -FailureMessage 'Could not ensure the cross-stack Docker network.'

$composeArgs = Get-BackendComposeArgs -RepoRoot $repoRoot -ScriptRoot $PSScriptRoot -EnvFile $envPath
$site = Get-FrappeSiteName -EnvPath $envPath

Push-Location $repoRoot
try {
    Write-Output '== Stage 4/9: building the Crispy Haven Frappe image =='
    & docker @composeArgs build backend
    Assert-LastExitCode -Message 'The Crispy Haven Frappe image failed to build.'

    Write-Output '== Stage 5/9: starting the Frappe stack =='
    & docker @composeArgs up -d
    Assert-LastExitCode -Message 'Frappe infrastructure stack failed to start.'

    Write-Output '== Stage 6/9: waiting for the site to be created and the stack to become ready =='
    $initExit = Wait-ContainerExit -ComposeProject 'crispy-haven-frappe' -Service 'site-init' -TimeoutSeconds 1800
    if ($null -eq $initExit) {
        $state = Get-ContainerState -ComposeProject 'crispy-haven-frappe' -Service 'site-init'
        $container = Get-ContainerName -ComposeProject 'crispy-haven-frappe' -Service 'site-init'
        & docker @composeArgs logs --tail 80 site-init
        throw "The site-init container ($container) did not finish within the timeout (state: $state)."
    }
    if ($initExit -ne 0) {
        & docker @composeArgs logs --tail 80 site-init
        throw "The site-init container failed with exit code $initExit. The site was not created or the apps were not installed."
    }
    Write-Output 'site-init completed successfully.'

    foreach ($service in @('backend', 'frontend')) {
        if (-not (Wait-ContainerHealthy -ComposeProject 'crispy-haven-frappe' -Service $service -TimeoutSeconds 900)) {
            & docker @composeArgs logs --tail 80 $service
            throw "The $service service did not become healthy within the timeout."
        }
        Write-Output "$service is healthy."
    }

    $serviceImageIds = [ordered]@{}
    foreach ($service in @('backend', 'frontend', 'site-init', 'websocket', 'queue-short', 'queue-long', 'scheduler')) {
        $containerName = Get-ContainerName -ComposeProject 'crispy-haven-frappe' -Service $service
        if (-not $containerName) {
            if ($service -ne 'site-init') {
                throw "Could not resolve the $service container while verifying immutable image provenance."
            }
            continue
        }
        $imageId = (& docker inspect --format '{{.Image}}' $containerName 2>$null)
        if ($LASTEXITCODE -ne 0 -or -not $imageId) {
            throw "Could not resolve the image ID used by $service."
        }
        $serviceImageIds[$service] = ([string]$imageId).Trim()
    }
    $uniqueImageIds = @($serviceImageIds.Values | Select-Object -Unique)
    if ($uniqueImageIds.Count -ne 1) {
        throw 'The Frappe services do not use the same immutable image ID. Refuse to proceed because backend, frontend and site-init could differ.'
    }
    Write-Output 'Backend, frontend, site-init and workers use the same custom image ID.'
}
finally {
    Pop-Location
}

if ($SkipProvisioning) {
    Write-Output 'Skipping provisioning as requested. The site is NOT ready for first browser access.'
    return
}

Push-Location $repoRoot
try {
    Write-Output '== Stage 7/9: provisioning the Crispy Haven Company and its defaults =='
    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.company_setup.verify_setup_contract') `
        -FailureMessage 'The ERPNext setup API contract could not be verified.' | Out-Null

    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.company_setup.provision_crispy_haven_company') `
        -FailureMessage 'The Crispy Haven Company could not be provisioned.' | Out-Null

    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.site_setup.configure_operational_site') `
        -FailureMessage 'The operational warehouse or site timezone could not be configured.' | Out-Null

    Write-Output '== Stage 8/9: provisioning the Adapter service identity =='
    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.service_identity.provision_service_identity') `
        -FailureMessage 'The Adapter service identity could not be provisioned.' | Out-Null

    Write-Output '== Stage 9/9: migrating, enabling scheduled jobs, and confirming the site is wizard-free =='
    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('migrate') `
        -FailureMessage 'The site migration failed.' | Out-Null

    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('enable-scheduler') `
        -FailureMessage 'The Frappe scheduler could not be enabled.' | Out-Null

    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.company_setup.configure_completed_desk_home_page') `
        -FailureMessage 'The completed Desk home page could not be normalized.' | Out-Null

    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.company_setup.assert_site_is_wizard_free') `
        -FailureMessage 'The site is not wizard-free.' | Out-Null

    Invoke-FrappeBench -ComposeArgs $composeArgs -Site $site `
        -BenchArguments @('execute', 'crispy_haven.service_identity.assert_service_identity') `
        -FailureMessage 'The Adapter service identity could not be verified.' | Out-Null
}
finally {
    Pop-Location
}

Write-Output ''
Write-Output 'The Frappe stack is ready.'
Write-Output "Open http://localhost:$((Get-EnvValue -Path $envPath -Name 'FRAPPE_HTTP_PORT' -Default '8081')) to reach the desk. The setup wizard is not shown."
