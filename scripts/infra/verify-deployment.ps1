param(
    # Also assert that a previous deployment did not leave duplicate records.
    [switch]$CheckDuplicates,
    # Which stack to verify. Use 'Frappe' on the machine that hosts the Frappe
    # stack and 'Application' on the machine that hosts Kong and the Adapter, so
    # each machine can verify the stack it actually owns.
    [ValidateSet('All', 'Frappe', 'Application')]
    [string]$Scope = 'All',
    # Host of the Frappe frontend. Defaults to the address the port binds to.
    # Set it to the other machine's hotspot address to verify a split deployment.
    [string]$FrappeHost = '',
    # Host of the Kong proxy. Defaults to the address the port binds to.
    # Set it to the other machine's hotspot address to verify a split deployment.
    [string]$KongHost = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

$envPath = Get-EnvFilePath -RepoRoot $repoRoot
if (-not (Test-Path -LiteralPath $envPath)) {
    throw 'Create .env first with scripts/infra/new-dev-env.ps1.'
}

$values = Read-EnvFile -Path $envPath
$site = if ($Scope -eq 'Application') {
    Get-EnvValue -Path $envPath -Name 'ERPNEXT_SITE'
}
else {
    Get-FrappeSiteName -EnvPath $envPath
}
if ($Scope -eq 'Application' -and -not $site) {
    throw 'ERPNEXT_SITE is required in .env for Application-scope verification.'
}
$frappePort = Get-EnvValue -Path $envPath -Name 'FRAPPE_HTTP_PORT' -Default '8081'
$kongPort = Get-EnvValue -Path $envPath -Name 'KONG_PROXY_HOST_PORT' -Default '8003'
$adminPassword = Get-EnvValue -Path $envPath -Name 'SITE_ADMIN_PASSWORD'

# The published ports bind to the loopback address by default. When they are
# published on every interface the host is reachable from the other laptops.
$frappeBind = Get-BindAddress -EnvPath $envPath -Name 'FRAPPE_HTTP_BIND_ADDRESS' -Default '127.0.0.1'
$kongBind = Get-BindAddress -EnvPath $envPath -Name 'KONG_PROXY_BIND_ADDRESS' -Default '127.0.0.1'
if (-not $FrappeHost) {
    # A wildcard bind address is for listening, not a useful destination. Verify
    # the local service through loopback unless an explicit remote host is given.
    $FrappeHost = if ((Test-IsLoopbackBindAddress -Address $frappeBind) -or $frappeBind -in @('0.0.0.0', '::')) { '127.0.0.1' } else { $frappeBind }
}
if (-not $KongHost) {
    $KongHost = if ((Test-IsLoopbackBindAddress -Address $kongBind) -or $kongBind -in @('0.0.0.0', '::')) { '127.0.0.1' } else { $kongBind }
}

# In infrastructure-only mode every /api/v1 business route answers 503 and the
# Adapter does not need to reach ERPNext. The verification reflects the mode
# that is actually configured instead of assuming the business APIs are on.
$infrastructureOnly = Test-InfrastructureOnly -EnvPath $envPath
$erpnextUrl = Get-EnvValue -Path $envPath -Name 'ERPNEXT_URL' -Default 'http://frappe-backend:8000'
if ($Scope -eq 'Application' -and -not $PSBoundParameters.ContainsKey('FrappeHost')) {
    [System.Uri]$remoteFrappeUri = $null
    if ([System.Uri]::TryCreate($erpnextUrl, [System.UriKind]::Absolute, [ref]$remoteFrappeUri)) {
        $FrappeHost = $remoteFrappeUri.Host
        $frappePort = $remoteFrappeUri.Port
    }
}

$frappeArgs = if ($Scope -eq 'Application') {
    @()
}
else {
    Get-BackendComposeArgs -RepoRoot $repoRoot -ScriptRoot $PSScriptRoot -EnvFile $envPath
}
$applicationArgs = @(
    'compose',
    '--project-name', 'crispy-haven-application',
    '--project-directory', $repoRoot,
    '--env-file', '.env',
    '-f', 'dev-backend/infrastructure/compose/application.yaml'
)

$failures = [System.Collections.Generic.List[string]]::new()
$deferred = [System.Collections.Generic.List[string]]::new()

function Test-DeploymentCheck {
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][scriptblock]$Check
    )
    try {
        & $Check
        Write-Output "PASS  $Label"
    }
    catch {
        Write-Output "FAIL  $Label"
        Write-Output "      $($_.Exception.Message)"
        $failures.Add($Label)
    }
}

function Test-DeploymentInfo {
    <#
    .SYNOPSIS
    Runs a check whose outcome is reported but does not fail the verification.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Label,
        [Parameter(Mandatory = $true)][scriptblock]$Check
    )
    try {
        & $Check
        Write-Output "PASS  $Label"
    }
    catch {
        Write-Output "DEFERRED  $Label"
        Write-Output "      $($_.Exception.Message)"
        $deferred.Add($Label)
    }
}

Write-Output '== Deployment verification =='
Write-Output "Scope: $Scope"
Write-Output "Frappe frontend: http://${FrappeHost}:$frappePort"
Write-Output "Kong proxy:      http://${KongHost}:$kongPort"
if ($infrastructureOnly) {
    Write-Output 'Business APIs:   disabled (CH_INFRASTRUCTURE_ONLY=true)'
}
else {
    Write-Output 'Business APIs:   enabled (CH_INFRASTRUCTURE_ONLY=false)'
}

# --- 1. The Frappe frontend answers on the published port -------------------
# The Frappe frontend only exists on the machine that hosts the Frappe stack.
# On the Kong/Adapter machine the check is skipped, so that stack can be
# verified on its own.
if ($Scope -ne 'Application') {
    Test-DeploymentCheck -Label "Frappe frontend responds on port $frappePort" -Check {
        if (-not (Wait-HttpOk -Url "http://${FrappeHost}:$frappePort/api/method/frappe.ping" -TimeoutSeconds 120)) {
            throw "The Frappe frontend did not answer on port $frappePort at $FrappeHost."
        }
    }

    Test-DeploymentCheck -Label 'HRMS asset publication is reachable through the frontend' -Check {
        $bundles = @(
            @{
                Directory = '/home/frappe/frappe-bench/assets/hrms/dist/js'
                Pattern = 'hrms.bundle.*.js'
                UrlDirectory = '/assets/hrms/dist/js'
            },
            @{
                Directory = '/home/frappe/frappe-bench/assets/hrms/dist/css'
                Pattern = 'hrms.bundle.*.css'
                UrlDirectory = '/assets/hrms/dist/css'
            }
        )

        foreach ($bundle in $bundles) {
            $findCommand = "find $($bundle.Directory) -maxdepth 1 -type f -name '$($bundle.Pattern)' -print -quit"
            $paths = & docker @frappeArgs exec -T backend sh -c $findCommand 2>&1
            $dockerExitCode = $LASTEXITCODE
            if ($dockerExitCode -ne 0) {
                throw "Could not inspect the HRMS bundle files in $($bundle.Directory): $($paths -join ' ')"
            }

            $bundlePath = [string]($paths | Select-Object -Last 1)
            $bundlePath = $bundlePath.Trim()
            if (-not $bundlePath) {
                throw "No HRMS bundle matching $($bundle.Pattern) was found in $($bundle.Directory)."
            }

            $bundleName = $bundlePath.Substring($bundlePath.LastIndexOf('/') + 1)
            $asset = "$($bundle.UrlDirectory)/$bundleName"
            $response = Invoke-WebRequest -Uri "http://${FrappeHost}:$frappePort$asset" `
                -UseBasicParsing -TimeoutSec 30
            if ([int]$response.StatusCode -ne 200) {
                throw "HRMS asset $asset returned HTTP $([int]$response.StatusCode)."
            }
            Write-Output "      HTTP 200 $asset"
        }

        $asset = '/assets/hrms/js/setup_wizard.js'
        $response = Invoke-WebRequest -Uri "http://${FrappeHost}:$frappePort$asset" `
            -UseBasicParsing -TimeoutSec 30
        if ([int]$response.StatusCode -ne 200) {
            throw "HRMS asset $asset returned HTTP $([int]$response.StatusCode)."
        }
        Write-Output "      HTTP 200 $asset"
    }
}

# --- 2. The site is genuinely wizard-free (server side) ----------------------
# This check runs 'bench' inside the local Frappe backend container, so it can
# only run on the machine that hosts the Frappe stack.
if ($Scope -ne 'Application') {
    Test-DeploymentCheck -Label 'The site reports itself as setup complete (bench assertion)' -Check {
        Invoke-FrappeBench -ComposeArgs $frappeArgs -Site $site `
            -BenchArguments @('execute', 'crispy_haven.company_setup.assert_site_is_wizard_free') `
            -FailureMessage 'The site is not wizard-free.' | Out-Null
    }

    # --- 3. The desk does not redirect to the setup wizard (browser equivalent) -
    # On Frappe v16 the wizard is enforced in the browser: the router calls
    # window.location.replace(frappe.boot.setup_wizard_url) when the boot payload says
    # setup_complete is false. The boot payload is embedded in the desk HTML, so
    # fetching /app as a signed-in Administrator reproduces exactly what a browser
    # sees and shows whether the wizard would be forced.
    Test-DeploymentCheck -Label 'The desk loads without the setup wizard' -Check {
        if (-not $adminPassword) {
            throw 'SITE_ADMIN_PASSWORD is missing from .env; the desk cannot be checked.'
        }

        $session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
        $loginBody = @{ usr = 'Administrator'; pwd = $adminPassword }
        try {
            Invoke-WebRequest -Uri "http://${FrappeHost}:$frappePort/api/method/login" `
                -Method Post -Body $loginBody -WebSession $session -UseBasicParsing -TimeoutSec 30 | Out-Null
        }
        catch {
            throw "Could not sign in as Administrator to check the desk: $($_.Exception.Message)"
        }

        $desk = Invoke-WebRequest -Uri "http://${FrappeHost}:$frappePort/app" `
            -WebSession $session -UseBasicParsing -TimeoutSec 60
        $html = $desk.Content

        if ($html -notmatch '"setup_complete"\s*:\s*true') {
            throw 'The desk boot payload does not report setup_complete = true; the browser would be redirected to the setup wizard.'
        }
        if ($html -match '"setup_wizard_url"') {
            throw 'The desk boot payload carries a setup_wizard_url; the browser would be redirected to the setup wizard.'
        }
        if ($html -match '"home_page"\s*:\s*"setup-wizard"' -or $html -match '"home_page"\s*:\s*''setup-wizard''') {
            throw 'The desk boot payload still publishes setup-wizard as desktop:home_page.'
        }

        $deskRoute = Invoke-WebRequest -Uri "http://${FrappeHost}:$frappePort/desk" `
            -WebSession $session -UseBasicParsing -TimeoutSec 60 -MaximumRedirection 10
        $deskPath = [string]$deskRoute.BaseResponse.ResponseUri.AbsolutePath
        if ($deskPath -match '(?i)setup-wizard') {
            throw "The authenticated Desk route redirected to $deskPath instead of remaining on Desk."
        }
    }

    # --- 4. The operational records exist ---------------------------------------
    Test-DeploymentCheck -Label 'The scheduler, Company, warehouses, defaults and roles are provisioned' -Check {
        Invoke-FrappeBench -ComposeArgs $frappeArgs -Site $site `
            -BenchArguments @('execute', 'crispy_haven.deployment_checks.assert_operational_deployment') `
            -FailureMessage 'The operational deployment is incomplete.' | Out-Null
    }

    # --- 5. The service identity is correctly provisioned ------------------------
    Test-DeploymentCheck -Label 'The Adapter service identity is provisioned and encrypted at rest' -Check {
        Invoke-FrappeBench -ComposeArgs $frappeArgs -Site $site `
            -BenchArguments @('execute', 'crispy_haven.service_identity.assert_service_identity') `
            -FailureMessage 'The Adapter service identity is not correctly provisioned.' | Out-Null
    }
}

if ($Scope -ne 'Frappe') {
    # --- 6. The Adapter authenticates against ERPNext ----------------------------
# Mandatory when the business APIs are enabled; advisory while they are disabled,
# because the Adapter answers 503 for every /api/v1 route in that mode.
if ($infrastructureOnly) {
    Test-DeploymentInfo -Label 'The Adapter reaches ERPNext (advisory: business APIs are disabled)' -Check {
        Push-Location $repoRoot
        try {
            $output = & docker @applicationArgs exec -T adapter node -e "fetch('http://127.0.0.1:3000/ready').then(async (r) => { console.log(r.status + ' ' + await r.text()); process.exit(r.ok ? 0 : 1); }).catch((e) => { console.error(String(e)); process.exit(1); })" 2>&1
            $exitCode = $LASTEXITCODE
        }
        finally {
            Pop-Location
        }
        $output | ForEach-Object { Write-Output "      $_" }
        if ($exitCode -ne 0) {
            throw "The Adapter could not reach ERPNext at $erpnextUrl. This is expected while the business APIs are disabled, or when the Frappe stack runs on another machine."
        }
    }
}
else {
    Test-DeploymentCheck -Label 'The Adapter authenticates against ERPNext' -Check {
        Push-Location $repoRoot
        try {
            $output = & docker @applicationArgs exec -T adapter node -e "fetch('http://127.0.0.1:3000/ready').then(async (r) => { console.log(r.status + ' ' + await r.text()); process.exit(r.ok ? 0 : 1); }).catch((e) => { console.error(String(e)); process.exit(1); })" 2>&1
            $exitCode = $LASTEXITCODE
        }
        finally {
            Pop-Location
        }
        $output | ForEach-Object { Write-Output "      $_" }
        if ($exitCode -ne 0) {
            throw "The Adapter could not authenticate against ERPNext at $erpnextUrl with the provisioned service identity."
        }
    }
}

# --- 7. Kong is healthy and routes to the Adapter ----------------------------
Test-DeploymentCheck -Label "Kong is healthy on port $kongPort and routes to the Adapter" -Check {
    $health = Invoke-WebRequest -Uri "http://${KongHost}:$kongPort/health" -UseBasicParsing -TimeoutSec 20
    if ([int]$health.StatusCode -ge 400) {
        throw "Kong /health returned HTTP $([int]$health.StatusCode)."
    }
}

# The business route answers 503 with a clear message while the business APIs
# are disabled. That is the expected answer in infrastructure-only mode, so it
# is asserted rather than ignored.
if ($infrastructureOnly) {
    Test-DeploymentCheck -Label 'Kong routes the business API and the Adapter reports the workflows as disabled' -Check {
        $result = Invoke-JsonRequest -Url "http://${KongHost}:$kongPort/api/v1/status" -TimeoutSeconds 30
        if ($result.StatusCode -ne 503) {
            throw "Kong /api/v1/status returned HTTP $($result.StatusCode); expected 503 while the business APIs are disabled."
        }
        if ($result.Body -notmatch 'disabled') {
            throw "Kong /api/v1/status did not report that the workflows are disabled. Body: $($result.Body)"
        }
    }
}
else {
    Test-DeploymentCheck -Label 'Kong routes the business API to the Adapter' -Check {
        $result = Invoke-JsonRequest -Url "http://${KongHost}:$kongPort/api/v1/status" -TimeoutSeconds 30
        if ($result.StatusCode -ge 400) {
            throw "The Kong /api/v1/status route returned HTTP $($result.StatusCode). Body: $($result.Body)"
        }
    }
}

}

# --- 8. No duplicates after a rerun -----------------------------------------
if ($CheckDuplicates -and $Scope -ne 'Application') {
    Test-DeploymentCheck -Label 'The deployment did not create duplicate records' -Check {
        Invoke-FrappeBench -ComposeArgs $frappeArgs -Site $site `
            -BenchArguments @('execute', 'crispy_haven.deployment_checks.assert_no_duplicate_operational_records') `
            -FailureMessage 'Duplicate operational records were found.' | Out-Null
    }
}

Write-Output ''
if ($deferred.Count -gt 0) {
    Write-Output ("Deferred checks (not failures):`n  - " + ($deferred -join "`n  - "))
    Write-Output ''
}
if ($failures.Count -gt 0) {
    Write-Error ("Deployment verification failed:`n  - " + ($failures -join "`n  - "))
    # A terminating error is used here, not "exit 1", so that a caller that
    # runs this script as a deployment stage (Invoke-ScriptStep) sees the
    # failure and stops the sequence. An "exit" would only end this script.
    throw 'The deployment is not verified.'
}

Write-Output 'Deployment verification passed.'
if ($Scope -ne 'Application') {
    Write-Output "Open http://${FrappeHost}:$frappePort to reach the desk. The setup wizard is not shown."
}
else {
    Write-Output "Kong proxy: http://${KongHost}:$kongPort"
}
# An explicit exit code makes the outcome unambiguous for the caller. The last
# native command in this script is a docker exec that may legitimately fail on
# a deferred check, and its exit code would otherwise leak out of the script.
exit 0
