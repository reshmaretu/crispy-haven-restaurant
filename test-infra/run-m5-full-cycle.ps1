param(
    [switch]$KeepAlive,
    [switch]$StockValidationOnly,
    [switch]$FrontendSmokeOnly,
    [switch]$AuditProbe,
    [switch]$ApiSurfaceProbe,
    [switch]$ExternalReachabilityProbe,
    [switch]$FrappeTestsOnly
)

$ErrorActionPreference = 'Stop'
if ($StockValidationOnly -and $FrontendSmokeOnly) { throw 'Choose only one isolated validation mode.' }
if ($AuditProbe -and ($StockValidationOnly -or $FrontendSmokeOnly)) { throw 'The audit probe requires full-cycle mode.' }
if ($ApiSurfaceProbe -and ($StockValidationOnly -or $FrontendSmokeOnly)) { throw 'The API surface probe requires full-cycle mode.' }
if ($ExternalReachabilityProbe -and ($StockValidationOnly -or $FrontendSmokeOnly)) { throw 'The external reachability probe requires full-cycle mode.' }
if ($FrappeTestsOnly -and ($StockValidationOnly -or $FrontendSmokeOnly -or $AuditProbe -or $ApiSurfaceProbe -or $ExternalReachabilityProbe)) {
    throw 'FrappeTestsOnly cannot be combined with other validation modes.'
}
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$runId = [guid]::NewGuid().ToString('N').Substring(0, 10)
$runMode = if ($FrappeTestsOnly) { 'frappe-tests' } elseif ($StockValidationOnly) { 'stock-validation' } elseif ($FrontendSmokeOnly) { 'frontend-smoke' } else { 'full-cycle' }
$project = "m5-$runMode-$runId"
$site = if ($FrappeTestsOnly) { "m5tests-$runId.local" } elseif ($StockValidationOnly -or $FrontendSmokeOnly) { "m3-$runId.local" } else { "m5full-$runId.local" }
$runRoot = Join-Path $repoRoot "test-results\m5-$runMode\$runId"
$logRoot = Join-Path $runRoot 'logs'
$envPath = Join-Path $runRoot '.env'
$composePath = Join-Path $PSScriptRoot 'docker-compose.m5-full-cycle.yml'
$frappeImage = "m5-full-cycle-frappe:$runId"
$adapterImage = "m5-full-cycle-adapter:$runId"
$script:composeStarted = $false
$script:composeArgs = @()
$script:secrets = @()
$results = [System.Collections.Generic.List[object]]::new()
$cleanupFailures = [System.Collections.Generic.List[string]]::new()
$failure = $null
$httpSummary = $null
$adapterRecoverySummary = $null
$persistenceSummary = $null
$frappeTestSummary = $null
$stockValidationSummary = $null
$auditProbeSummary = $null
$apiSurfaceProbeSummary = $null
$frontendSmokeSummary = $null
$m7JourneySummary = $null
$stockSeedCount = 0
$preexistingIds = @()

function New-Secret {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return [System.BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
}

function Protect-Text([string]$Text) {
    $result = $Text
    foreach ($secret in $script:secrets) {
        if ($secret) { $result = $result.Replace($secret, '[REDACTED]') }
    }
    return $result
}

function Save-Log([string]$Name, [string]$Text) {
    $path = Join-Path $logRoot $Name
    [System.IO.File]::WriteAllText($path, (Protect-Text $Text), (New-Object System.Text.UTF8Encoding($false)))
    return $path
}

function Invoke-Captured {
    param([string]$Name, [string]$LogName, [scriptblock]$Command)
    $oldPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = @(& $Command 2>&1)
        $exitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $oldPreference
    }
    $text = ($output | ForEach-Object { "$_" }) -join [Environment]::NewLine
    $path = Save-Log $LogName $text
    $results.Add([pscustomobject]@{ name = $Name; exit_code = $exitCode; log = $path })
    Write-Host "$Name (exit $exitCode)"
    if ($exitCode -ne 0) {
        Write-Output (Protect-Text $text)
        throw "$Name failed with exit code $exitCode."
    }
    return $text
}

function Get-ServiceId([string]$Service) {
    $ids = @(& docker @script:composeArgs ps -a -q $Service)
    if ($LASTEXITCODE -ne 0) { throw "Could not inspect service $Service." }
    return [string]($ids | Where-Object { $_ } | Select-Object -First 1)
}

function Get-FreeLoopbackPort([int[]]$ExcludedPorts = @()) {
    do {
        $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
        try {
            $listener.Start()
            $port = $listener.LocalEndpoint.Port
        } finally {
            $listener.Stop()
        }
    } while ($ExcludedPorts -contains $port)
    return $port
}

function Wait-SiteInit {
    $deadline = (Get-Date).AddMinutes(20)
    do {
        $id = Get-ServiceId 'site-init'
        if ($id) {
            $state = & docker inspect --format '{{.State.Status}}|{{.State.ExitCode}}' $id
            if ($state -eq 'exited|0') { return }
            if ($state -match '^exited\|') {
                $logs = & docker logs $id 2>&1
                Save-Log 'site-init-failure.log' (($logs | ForEach-Object { "$_" }) -join "`n") | Out-Null
                throw "Site initialization failed: $state"
            }
        }
        Start-Sleep -Seconds 5
    } while ((Get-Date) -lt $deadline)
    throw 'Timed out waiting for site installation.'
}

function Wait-Healthy([string]$Service) {
    $deadline = (Get-Date).AddMinutes(5)
    do {
        $id = Get-ServiceId $Service
        if ($id) {
            $state = & docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $id
            if ($state -eq 'healthy') { return }
            if ($state -match 'unhealthy|exited|dead') { throw "$Service entered state $state." }
        }
        Start-Sleep -Seconds 3
    } while ((Get-Date) -lt $deadline)
    throw "Timed out waiting for $Service health."
}

function Wait-KongEdge {
    $deadline = (Get-Date).AddMinutes(3)
    $lastError = 'No request attempted yet.'
    do {
        try {
            $response = Invoke-WebRequest -Uri "$env:M5_KONG_ORIGIN/health" -Method Get -UseBasicParsing -TimeoutSec 5
            if ($response.StatusCode -eq 200) {
                Save-Log 'kong-edge-ready.log' "HTTP 200 from $env:M5_KONG_ORIGIN/health" | Out-Null
                return
            }
            $lastError = "Unexpected HTTP status $($response.StatusCode)."
        } catch {
            $lastError = $_.Exception.Message
        }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    Save-Log 'kong-edge-ready.log' $lastError | Out-Null
    throw "Kong edge did not become reachable: $lastError"
}

New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
$kongPort = Get-FreeLoopbackPort
$frappePort = Get-FreeLoopbackPort -ExcludedPorts @($kongPort)
$frontendPorts = @{}
foreach ($appName in @('KIOSK', 'CASHIER', 'KDS', 'STATUS_BOARD')) {
    $frontendPorts[$appName] = Get-FreeLoopbackPort -ExcludedPorts (@($kongPort) + @($frontendPorts.Values))
}

$dbPassword = New-Secret
$adminPassword = New-Secret
$apiKey = (New-Secret).Substring(0, 32)
$apiSecret = New-Secret
$jwtSecret = New-Secret
$cashierPassword = New-Secret
$kitchenPassword = New-Secret
$capabilitySecret = New-Secret
$cashierUser = "m5-cashier-$runId@example.test"
$kitchenUser = "m5-kitchen-$runId@example.test"
$serviceUser = "m5-adapter-$runId@example.test"
$script:secrets = @($dbPassword, $adminPassword, $apiKey, $apiSecret, $jwtSecret, $cashierPassword, $kitchenPassword, $capabilitySecret)
$envLines = @(
    "M5_PROJECT=$project",
    "M5_RUN_ID=$runId",
    "M5_SITE=$site",
    "M5_FRAPPE_IMAGE=$frappeImage",
    "M5_ADAPTER_IMAGE=$adapterImage",
    "M5_KONG_PORT=$kongPort",
    "M5_KONG_BIND_ADDRESS=$(if ($ExternalReachabilityProbe) { '0.0.0.0' } else { '127.0.0.1' })",
    "M5_FRAPPE_PORT=$frappePort",
    "M5_FRAPPE_BIND_ADDRESS=$(if ($ExternalReachabilityProbe) { '0.0.0.0' } else { '127.0.0.1' })",
    "M5_DB_PASSWORD=$dbPassword",
    "M5_ADMIN_PASSWORD=$adminPassword",
    "M5_ERPNEXT_API_KEY=$apiKey",
    "M5_ERPNEXT_API_SECRET=$apiSecret",
    "M5_JWT_SECRET=$jwtSecret",
    "M5_CASHIER_USER=$cashierUser",
    "M5_KITCHEN_USER=$kitchenUser",
    "M5_SERVICE_USER=$serviceUser",
    "M5_CASHIER_PASSWORD=$cashierPassword",
    "M5_KITCHEN_PASSWORD=$kitchenPassword",
    "M5_DEMO_CAPABILITY_SECRET=$capabilitySecret"
)
[System.IO.File]::WriteAllText($envPath, ($envLines -join [Environment]::NewLine), (New-Object System.Text.UTF8Encoding($false)))
$script:composeArgs = @('compose', '--project-name', $project, '--project-directory', $repoRoot, '--env-file', $envPath, '-f', $composePath)
$env:M5_KONG_ORIGIN = "http://127.0.0.1:$kongPort"
$env:M5_RUN_ID = $runId
$env:M5_ITEM_CODE = 'M5-SYNTHETIC-NON-STOCK'
$env:M5_HTTP_EVIDENCE = Join-Path $runRoot 'http-evidence.json'
$env:M5_ADAPTER_RECOVERY_EVIDENCE = Join-Path $runRoot 'adapter-recovery-evidence.json'
$env:M5_FRONTEND_SMOKE_EVIDENCE = Join-Path $runRoot 'frontend-smoke-evidence.json'
$env:M5_M7_JOURNEY_EVIDENCE = Join-Path $runRoot 'm7-frontend-journey-evidence.json'
$env:M5_PERSISTENCE_EVIDENCE = Join-Path $runRoot 'checklist-persistence-evidence.json'
$env:M5_COMPOSE_PROJECT = $project
$env:M5_COMPOSE_DIRECTORY = $repoRoot
$env:M5_COMPOSE_FILE = $composePath
$env:M5_ENV_FILE = $envPath
$env:M5_SITE = $site
$env:M5_CASHIER_USER = $cashierUser
$env:M5_KITCHEN_USER = $kitchenUser
$env:M5_CASHIER_PASSWORD = $cashierPassword
$env:M5_KITCHEN_PASSWORD = $kitchenPassword
$env:M5_KIOSK_PORT = "$($frontendPorts['KIOSK'])"
$env:M5_CASHIER_PORT = "$($frontendPorts['CASHIER'])"
$env:M5_KDS_PORT = "$($frontendPorts['KDS'])"
$env:M5_STATUS_BOARD_PORT = "$($frontendPorts['STATUS_BOARD'])"

try {
    $preexistingIds = @(& docker ps -aq --no-trunc)
    $beforeSnapshot = @(& docker ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.Status}}') -join "`n"
    Save-Log 'preexisting-containers.log' $beforeSnapshot | Out-Null
    Save-Log 'git-status-before.log' ((@(& git -C $repoRoot status --porcelain=v1 --untracked-files=all) -join "`n")) | Out-Null
    Save-Log 'upstream-diff-before.log' ((@(& git -C $repoRoot diff --name-only -- dev-backend/infrastructure/erpnext/apps dev-backend/infrastructure/frappe) -join "`n")) | Out-Null
    Invoke-Captured 'Docker engine' 'docker-version.log' { & docker version --format '{{.Server.Version}}' } | Out-Null
    Invoke-Captured 'Validate isolated Compose' 'compose-config.log' { & docker @script:composeArgs config --quiet } | Out-Null
    Invoke-Captured 'Rendered Kong service configuration' 'kong-rendered-config.log' { & docker @script:composeArgs config test-kong } | Out-Null
    $conflicts = @(& docker ps -aq --filter "label=com.docker.compose.project=$project")
    if ($conflicts.Count -gt 0) { throw "Generated Compose project already exists: $project" }

    Invoke-Captured 'Build exact custom-app and Adapter images' 'image-build.log' { & docker @script:composeArgs build backend test-adapter } | Out-Null
    $script:composeStarted = $true
    Invoke-Captured 'Start uniquely isolated full stack' 'compose-up.log' { & docker @script:composeArgs up -d } | Out-Null
    Wait-SiteInit
    $siteInitId = Get-ServiceId 'site-init'
    Save-Log 'site-init-migration.log' ((@(& docker logs $siteInitId 2>&1) -join "`n")) | Out-Null
    Wait-Healthy 'backend'
    Wait-Healthy 'test-adapter'
    Invoke-Captured 'Framework versions' 'bench-version.log' { & docker @script:composeArgs exec -T backend bench version } | Out-Null
    Invoke-Captured 'Installed applications' 'site-apps.log' { & docker @script:composeArgs exec -T backend bench --site $site list-apps } | Out-Null
    Invoke-Captured 'Unique image identities' 'image-identities.log' { & docker image inspect $frappeImage $adapterImage --format '{{.RepoTags}}|{{.Id}}' } | Out-Null
    Invoke-Captured 'Upstream application source status' 'upstream-source-status.log' {
        & docker @script:composeArgs exec -T backend sh -c 'for app in frappe erpnext hrms; do echo "[$app]"; git -C "/home/frappe/frappe-bench/apps/$app" rev-parse HEAD 2>/dev/null || echo metadata-unavailable; git -C "/home/frappe/frappe-bench/apps/$app" status --porcelain 2>/dev/null || true; done'
    } | Out-Null

    Invoke-Captured 'Set disposable site country default' 'test-country-default.log' {
        & docker @script:composeArgs exec -T backend bench --site $site execute frappe.db.set_default --args "['country', 'Philippines']"
    } | Out-Null
    Invoke-Captured 'Enable isolated Frappe tests' 'enable-tests.log' { & docker @script:composeArgs exec -T backend bench --site $site set-config allow_tests true } | Out-Null
    $testsOutput = Invoke-Captured 'Crispy Haven Frappe suite' 'frappe-app-tests.log' {
        & docker @script:composeArgs exec -T backend bench --verbose --site $site run-tests --app crispy_haven
    }
    $testingLogOutput = Invoke-Captured 'Capture Frappe test log' 'frappe-testing-log.log' {
        & docker @script:composeArgs exec -T backend sh -c 'cat /home/frappe/frappe-bench/logs/frappe.testing.log'
    }
    $testSummaryOutput = "$testsOutput`n$testingLogOutput"
    $testMatch = [regex]::Match($testSummaryOutput, '(?m)(?:Running|Ran)\s+(\d+)\s+[^\r\n]*?tests?')
    $testClassCount = @(
        $testSummaryOutput -split '\r?\n' |
            Where-Object { $_ -match 'INFO frappe\.testing crispy_haven\.tests\.[A-Za-z0-9_]+\.[A-Za-z0-9_]+' }
    ).Count
    $testCountConfirmed = $testMatch.Success -and [int]$testMatch.Groups[1].Value -gt 0
    if (-not $testCountConfirmed) {
        throw "Frappe test count could not be confirmed from stdout or the test log; found $testClassCount test classes."
    }
    $skipMatch = [regex]::Match($testsOutput, 'skipped[=: ]+(\d+)')
    $frappeTestSummary = @{
        executed = $true
        count = [int]$testMatch.Groups[1].Value
        test_classes = $testClassCount
        failed = 0
        skipped = if ($skipMatch.Success) { [int]$skipMatch.Groups[1].Value } else { 0 }
    }

    $prepareKwargs = "{'run_id': '$runId'}"
    if ($FrappeTestsOnly) {
        Write-Output 'Frappe application tests completed; skipping business/payment and browser workflow probes.'
    } elseif ($StockValidationOnly) {
        Invoke-Captured 'Prepare isolated stock-test company and service identities' 'stock-company-fixtures.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.prepare_full_cycle_fixtures --kwargs $prepareKwargs
        } | Out-Null
        Invoke-Captured 'Configure stock reservations for disposable validation' 'stock-site-configuration.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.m3_validation.configure_isolated_m3_site --kwargs $prepareKwargs
        } | Out-Null
        Invoke-Captured 'Create synthetic stock using submitted Material Receipt' 'stock-fixture-preparation.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.m3_validation.prepare_isolated_validation_fixtures --kwargs $prepareKwargs
        } | Out-Null
        $stockSeedCount = 1
        Invoke-Captured 'Run isolated stock reservation, acceptance, and expiry validations' 'stock-validation.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.m3_validation.run_m5_stock_validation --kwargs $prepareKwargs
        } | Out-Null
        $stockValidationSummary = @{
            passed = $true
            stock_seed_count = $stockSeedCount
            stock_receipt_method = 'Submitted ERPNext Material Receipt'
            evidence_log = Join-Path $logRoot 'stock-validation.log'
        }
    } elseif ($FrontendSmokeOnly) {
        Invoke-Captured 'Prepare isolated non-stock frontend fixtures' 'frontend-fixture-preparation.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.prepare_full_cycle_fixtures --kwargs $prepareKwargs
        } | Out-Null
        Wait-Healthy 'test-kong'
        Wait-KongEdge
        Invoke-Captured 'Four-app Vite-to-Kong smoke acceptance' 'frontend-smoke.log' {
            & node (Join-Path $PSScriptRoot 'frontend-smoke.mjs')
        } | Out-Null
        $frontendSmokeSummary = Get-Content -Raw -LiteralPath $env:M5_FRONTEND_SMOKE_EVIDENCE | ConvertFrom-Json
        Invoke-Captured 'M7 integrated four-app browser journey' 'm7-frontend-journey.log' {
            & node (Join-Path $PSScriptRoot 'm7-frontend-journey.mjs')
        } | Out-Null
        $m7JourneySummary = Get-Content -Raw -LiteralPath $env:M5_M7_JOURNEY_EVIDENCE | ConvertFrom-Json
        if (-not $m7JourneySummary.passed) { throw 'M7 integrated browser journey did not pass.' }
    } else {
        Invoke-Captured 'Prepare no-stock synthetic fixtures' 'fixture-preparation.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.prepare_full_cycle_fixtures --kwargs $prepareKwargs
        } | Out-Null
        Invoke-Captured 'Persist Redis restart probe' 'redis-probe-before.log' {
            & docker @script:composeArgs exec -T test-payment-locks redis-cli SET "m5:$runId`:restart-probe" synthetic-preserved-value
        } | Out-Null
        Invoke-Captured 'Restart only isolated operational Redis' 'redis-restart.log' { & docker @script:composeArgs restart test-payment-locks } | Out-Null
        Wait-Healthy 'test-payment-locks'
        $redisProbe = Invoke-Captured 'Verify Redis restart persistence' 'redis-probe-after.log' {
            & docker @script:composeArgs exec -T test-payment-locks redis-cli GET "m5:$runId`:restart-probe"
        }
        if ($redisProbe.Trim() -ne 'synthetic-preserved-value') { throw 'Redis restart probe was not preserved.' }
        Invoke-Captured 'Restart only isolated ERPNext backend' 'backend-restart.log' { & docker @script:composeArgs restart backend } | Out-Null
        Wait-Healthy 'backend'
        Invoke-Captured 'Verify fixtures after service restarts' 'fixture-restart-verification.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.prepare_full_cycle_fixtures --kwargs $prepareKwargs
        } | Out-Null
        Wait-Healthy 'test-kong'
        Invoke-Captured 'Inspect Kong host port bindings' 'kong-port-bindings.log' {
            $kongId = Get-ServiceId 'test-kong'
            & docker inspect --format '{{json .HostConfig.PortBindings}}|{{json .NetworkSettings.Ports}}' $kongId
        } | Out-Null
        Wait-KongEdge
        if ($ExternalReachabilityProbe) {
            $hostAddress = @(
                Get-NetIPAddress -AddressFamily IPv4 |
                    Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' } |
                    Select-Object -First 1 -ExpandProperty IPAddress
            )[0]
            if (-not $hostAddress) { throw 'No non-loopback IPv4 address was available for external reachability.' }
            $kongExternal = Invoke-WebRequest -Uri "http://$hostAddress`:$kongPort/health" -UseBasicParsing -TimeoutSec 10
            $frappeExternal = Invoke-WebRequest -Uri "http://$hostAddress`:$frappePort/api/method/frappe.ping" -UseBasicParsing -TimeoutSec 10
            if ($kongExternal.StatusCode -ne 200 -or $frappeExternal.StatusCode -ne 200) {
                throw 'External host-IP reachability probe failed.'
            }
            [ordered]@{
                probe_completed = $true
                host_address = $hostAddress
                hostname = $env:COMPUTERNAME
                kong_port = $kongPort
                frappe_port = $frappePort
                kong_status = $kongExternal.StatusCode
                frappe_status = $frappeExternal.StatusCode
                separate_machine = $false
            } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $runRoot 'external-reachability-evidence.json') -Encoding UTF8
        }

        Invoke-Captured 'Full Kong-Adapter-ERPNext HTTP business cycle' 'http-driver.log' {
            & node (Join-Path $PSScriptRoot 'full-cycle-http.mjs')
        } | Out-Null
        $httpEvidence = Get-Content -Raw -LiteralPath $env:M5_HTTP_EVIDENCE | ConvertFrom-Json
        $httpSummary = $httpEvidence.summary
        $business = $httpEvidence.business
        $persistenceCase = $httpEvidence.cases.checklist_persistence
        if (-not $persistenceCase -or -not $persistenceCase.sales_order -or -not $persistenceCase.checklist_id) {
            throw 'The HTTP driver did not produce the checklist persistence fixture.'
        }
        $env:M5_PERSISTENCE_ORDER_ID = [string]$persistenceCase.sales_order
        $env:M5_PERSISTENCE_PUBLIC_ORDER_NUMBER = [string]$persistenceCase.public_order_number
        $env:M5_PERSISTENCE_CHECKLIST_ID = [string]$persistenceCase.checklist_id
        Invoke-Captured 'Restart only isolated Adapter after business cycle' 'adapter-restart.log' {
            & docker @script:composeArgs restart test-adapter
        } | Out-Null
        Wait-Healthy 'test-adapter'
        Wait-KongEdge
        Invoke-Captured 'Replay committed order after Adapter restart' 'adapter-recovery.log' {
            & node (Join-Path $PSScriptRoot 'verify-adapter-restart-recovery.mjs')
        } | Out-Null
        $adapterRecoveryEvidence = Get-Content -Raw -LiteralPath $env:M5_ADAPTER_RECOVERY_EVIDENCE | ConvertFrom-Json
        $adapterRecoverySummary = $adapterRecoveryEvidence
        if (-not $adapterRecoverySummary.passed) { throw 'Adapter restart recovery evidence did not pass.' }
        Invoke-Captured 'Restart isolated Redis cache' 'redis-cache-restart.log' {
            & docker @script:composeArgs restart redis-cache
        } | Out-Null
        Wait-Healthy 'redis-cache'
        Invoke-Captured 'Restart isolated Redis queue' 'redis-queue-restart.log' {
            & docker @script:composeArgs restart redis-queue
        } | Out-Null
        Wait-Healthy 'redis-queue'
        Invoke-Captured 'Restart isolated ERPNext backend after checklist write' 'backend-persistence-restart.log' {
            & docker @script:composeArgs restart backend
        } | Out-Null
        Wait-Healthy 'backend'
        Wait-Healthy 'test-adapter'
        Wait-KongEdge
        Invoke-Captured 'Verify checklist persistence after navigation and service restarts' 'checklist-persistence.log' {
            & node (Join-Path $PSScriptRoot 'verify-checklist-persistence.mjs')
        } | Out-Null
        $persistenceSummary = Get-Content -Raw -LiteralPath $env:M5_PERSISTENCE_EVIDENCE | ConvertFrom-Json
        if ($persistenceSummary.summary.failed -ne 0) { throw 'Checklist persistence verification reported failures.' }
        $verifyKwargs = "{'run_id': '$runId', 'sales_order': '$($business.sales_order)', 'public_order_number': '$($business.public_order_number)', 'payment_attempt': '$($business.payment_attempt)'}"
        Invoke-Captured 'Authoritative ERPNext and no-stock verification' 'erpnext-cycle-verification.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.verify_full_cycle --kwargs $verifyKwargs
        } | Out-Null
        Invoke-Captured 'Authoritative expanded HTTP case verification' 'erpnext-additional-cases-verification.log' {
            & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.verify_additional_cases --kwargs $prepareKwargs
        } | Out-Null
        if ($AuditProbe) {
            $auditKwargs = "{'run_id': '$runId', 'sales_order': '$($business.sales_order)', 'actors': {'cashier': '$cashierUser', 'kitchen': '$kitchenUser', 'service': '$serviceUser'}}"
            $auditOutput = Invoke-Captured 'Probe isolated Frappe Comment access and integrity' 'audit-probe.log' {
                & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.probe_audit_comment_access --kwargs $auditKwargs
            }
            $auditProbeSummary = $auditOutput | ConvertFrom-Json
            if (-not $auditProbeSummary.probe_completed -or -not $auditProbeSummary.synthetic_only) {
                throw 'Audit probe did not produce confirmed disposable-site evidence.'
            }
            $unprotectedAuditRecords = @(
                $auditProbeSummary.observations | Where-Object {
                    -not $_.integrity_preserved -or
                    $_.edit_allowed -or
                    $_.edit_persisted -or
                    $_.delete_allowed -or
                    -not $_.exists_after_delete_attempt
                }
            )
            if ($unprotectedAuditRecords.Count) {
                throw 'An audit Comment was editable or deletable despite the integrity guard.'
            }
            $auditProbeSummary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $runRoot 'audit-probe-evidence.json') -Encoding UTF8
        }
        if ($ApiSurfaceProbe) {
            $apiSurfaceOutput = Invoke-Captured 'Probe direct Frappe API surface restrictions' 'api-surface-probe.log' {
                & docker @script:composeArgs exec -T `
                    -e "M5_SITE=$site" `
                    -e "M5_CASHIER_USER=$cashierUser" `
                    -e "M5_CASHIER_PASSWORD=$cashierPassword" `
                    -e "M5_KITCHEN_USER=$kitchenUser" `
                    -e "M5_KITCHEN_PASSWORD=$kitchenPassword" `
                    -e "M5_SERVICE_USER=$serviceUser" `
                    -e "M5_ERPNEXT_API_KEY=$apiKey" `
                    -e "M5_ERPNEXT_API_SECRET=$apiSecret" `
                    -e "M5_SALES_ORDER=$($business.sales_order)" `
                    test-adapter node /tmp/verify-api-surface.mjs
            }
            $apiSurfaceProbeSummary = $apiSurfaceOutput | ConvertFrom-Json
            if (
                -not $apiSurfaceProbeSummary.probe_completed -or
                -not $apiSurfaceProbeSummary.direct_frappe_http -or
                -not $apiSurfaceProbeSummary.synthetic_only
            ) {
                throw 'API surface probe did not produce confirmed direct-Frappe evidence.'
            }
            $apiSurfaceLogKwargs = "{'run_id': '$runId'}"
            Invoke-Captured 'Verify direct-Frappe denial logs' 'api-surface-denial-logs.log' {
                & docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.verify_api_surface_deny_logs --kwargs $apiSurfaceLogKwargs
            } | Out-Null
            $apiSurfaceProbeSummary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $runRoot 'api-surface-probe-evidence.json') -Encoding UTF8
        }
    }
} catch {
    $failure = $_
    if ($script:composeStarted -and (Test-Path -LiteralPath $env:M5_HTTP_EVIDENCE)) {
        try {
            $failedHttp = Get-Content -Raw -LiteralPath $env:M5_HTTP_EVIDENCE | ConvertFrom-Json
            $diagnosticOrder = $failedHttp.business.sales_order
            if ($diagnosticOrder) {
                $diagnosticKwargs = "{'run_id': '$runId', 'sales_order': '$diagnosticOrder'}"
                $oldPreference = $ErrorActionPreference
                try {
                    $ErrorActionPreference = 'Continue'
                    $diagnosticOutput = @(& docker @script:composeArgs exec -T backend bench --site $site execute crispy_haven.tests.full_cycle_validation.diagnose_order_after_failure --kwargs $diagnosticKwargs 2>&1)
                    $diagnosticExit = $LASTEXITCODE
                } finally {
                    $ErrorActionPreference = $oldPreference
                }
                $diagnosticText = ($diagnosticOutput | ForEach-Object { "$_" }) -join [Environment]::NewLine
                Save-Log 'failure-order-diagnostics.log' "exit=$diagnosticExit`n$diagnosticText" | Out-Null
            }
        } catch {
            Save-Log 'failure-order-diagnostics-error.log' (Protect-Text $_.Exception.Message) | Out-Null
        }
    }
    Write-Error $_
} finally {
    if ($script:composeStarted) {
        $oldPreference = $ErrorActionPreference
        try {
            $ErrorActionPreference = 'Continue'
            Save-Log 'compose-ps-before-cleanup.log' ((@(& docker @script:composeArgs ps -a) -join "`n")) | Out-Null
            Save-Log 'isolated-service-logs.log' ((@(& docker @script:composeArgs logs --no-color 2>&1) -join "`n")) | Out-Null
            if (-not $KeepAlive) {
                $cleanupOutput = @(& docker @script:composeArgs down --volumes --remove-orphans 2>&1)
                $cleanupExit = $LASTEXITCODE
                Save-Log 'compose-cleanup.log' (($cleanupOutput | ForEach-Object { "$_" }) -join "`n") | Out-Null
                if ($cleanupExit -ne 0) { $cleanupFailures.Add("Compose down exited $cleanupExit.") }
            } else {
                $cleanupFailures.Add('KeepAlive was requested; teardown remains outstanding.')
            }
        } finally {
            $ErrorActionPreference = $oldPreference
        }
    }
    if (-not $KeepAlive) {
        foreach ($image in @($frappeImage, $adapterImage)) {
            $oldPreference = $ErrorActionPreference
            try {
                $ErrorActionPreference = 'Continue'
                & docker image inspect $image 2>$null | Out-Null
                if ($LASTEXITCODE -eq 0) {
                    $imageOutput = @(& docker image rm $image 2>&1)
                    $imageExit = $LASTEXITCODE
                } else {
                    $imageOutput = @('Unique image was not created; no cleanup required.')
                    $imageExit = 0
                }
                Save-Log ("image-cleanup-" + ($image -replace '[:/]', '-') + '.log') (($imageOutput | ForEach-Object { "$_" }) -join "`n") | Out-Null
                if ($imageExit -ne 0) { $cleanupFailures.Add("Image cleanup failed for ${image}: $imageExit") }
            } finally {
                $ErrorActionPreference = $oldPreference
            }
        }
    }
    $remainingContainers = @(& docker ps -aq --filter "label=com.docker.compose.project=$project")
    $remainingVolumes = @(& docker volume ls -q --filter "name=${project}_")
    $remainingNetworks = @(& docker network ls -q --filter "name=${project}_")
    if (-not $KeepAlive -and ($remainingContainers.Count -or $remainingVolumes.Count -or $remainingNetworks.Count)) {
        $cleanupFailures.Add('Residual isolated containers, volumes, or networks remain.')
    }
    $afterIds = @(& docker ps -aq --no-trunc)
    $missingPreexisting = @($preexistingIds | Where-Object { $_ -and $afterIds -notcontains $_ })
    if ($missingPreexisting.Count) { $cleanupFailures.Add('A pre-existing container is missing after the run.') }
    Save-Log 'git-status-after.log' ((@(& git -C $repoRoot status --porcelain=v1 --untracked-files=all) -join "`n")) | Out-Null
    Save-Log 'upstream-diff-after.log' ((@(& git -C $repoRoot diff --name-only -- dev-backend/infrastructure/erpnext/apps dev-backend/infrastructure/frappe) -join "`n")) | Out-Null
    Save-Log 'residual-resources.log' ((@($remainingContainers + $remainingVolumes + $remainingNetworks) -join "`n")) | Out-Null
    if (Test-Path -LiteralPath $envPath) { Remove-Item -LiteralPath $envPath -Force }
    foreach ($name in @('M5_CASHIER_PASSWORD', 'M5_KITCHEN_PASSWORD')) { Remove-Item "Env:$name" -ErrorAction SilentlyContinue }
    $summary = [ordered]@{
        run_id = $runId
        project = $project
        site = $site
        evidence_root = $runRoot
        started_resources_were_unique = $true
        shared_or_live_targets = @()
        stock_seed_count = $stockSeedCount
        stock_validation = $stockValidationSummary
        audit_probe = $auditProbeSummary
        api_surface_probe = $apiSurfaceProbeSummary
        frontend_smoke = $frontendSmokeSummary
        m7_frontend_journey = $m7JourneySummary
        frappe_tests = $frappeTestSummary
        http_summary = $httpSummary
        adapter_recovery = $adapterRecoverySummary
        checklist_persistence = $persistenceSummary
        results = @($results)
        failure = if ($failure) { $failure.Exception.Message } else { $null }
        cleanup_requested = (-not $KeepAlive)
        cleanup_failures = @($cleanupFailures)
        missing_preexisting_containers = @($missingPreexisting)
        residual_resources = @($remainingContainers + $remainingVolumes + $remainingNetworks)
    }
    $summary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $runRoot 'run-summary.json') -Encoding UTF8
}
if ($failure) { throw $failure }
if ($cleanupFailures.Count) { throw "M5 $runMode cleanup failures: $($cleanupFailures -join ' ')" }
Write-Output "M5 $runMode verification completed. Evidence: $runRoot"
