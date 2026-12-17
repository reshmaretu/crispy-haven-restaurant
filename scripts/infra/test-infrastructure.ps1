$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'common.ps1')

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location $repoRoot
try {
    . (Join-Path $PSScriptRoot 'frappe-compose.ps1')
    $appCompose = @(
        'compose', '--project-name', 'crispy-haven-application',
        '--project-directory', $repoRoot,
        '--env-file', '.env',
        '-f', 'dev-backend/infrastructure/compose/application.yaml'
    )
    $frappeCompose = Get-FrappeComposeArgs -RepoRoot $repoRoot

    function Get-ServiceContainer {
        param([string[]]$ComposeArgs, [string]$Service, [switch]$All)

        $dockerArgs = @($ComposeArgs)
        if ($All) {
            $dockerArgs += @('ps', '-a', '-q', $Service)
        }
        else {
            $dockerArgs += @('ps', '-q', $Service)
        }
        $containerIds = & docker @dockerArgs
        $dockerExitCode = $LASTEXITCODE
        if ($dockerExitCode -ne 0) {
            throw "Could not inspect Compose service $Service."
        }
        $id = @($containerIds | Where-Object { $_ } | Select-Object -First 1)
        return ([string]$id[0]).Trim()
    }

    function Wait-ServiceHealthy {
        param([string[]]$ComposeArgs, [string]$Service, [int]$TimeoutSeconds = 600)

        $limit = (Get-Date).AddSeconds($TimeoutSeconds)
        do {
            $id = Get-ServiceContainer -ComposeArgs $ComposeArgs -Service $Service
            if ($id) {
                $status = (& docker inspect --format '{{.State.Health.Status}}' $id 2>$null)
                if ($status -eq 'healthy') {
                    Write-Output "healthy: $Service"
                    return
                }
                $state = (& docker inspect --format '{{.State.Status}}' $id 2>$null)
                if ($state -eq 'exited') {
                    throw "Compose service $Service exited before becoming healthy."
                }
            }
            Start-Sleep -Seconds 5
        } while ((Get-Date) -lt $limit)

        throw "Timed out waiting for $Service to become healthy."
    }

    function Require-ServiceRunning {
        param([string[]]$ComposeArgs, [string]$Service)

        $id = Get-ServiceContainer -ComposeArgs $ComposeArgs -Service $Service
        if (-not $id) {
            throw "Compose service $Service is not running."
        }
        $state = (& docker inspect --format '{{.State.Status}}' $id)
        if ($LASTEXITCODE -ne 0 -or $state -ne 'running') {
            throw "Compose service $Service is not running."
        }
        Write-Output "running: $Service"
    }

    function Require-OneShotSuccess {
        param([string[]]$ComposeArgs, [string]$Service)

        $id = Get-ServiceContainer -ComposeArgs $ComposeArgs -Service $Service -All
        if (-not $id) {
            throw "One-shot service $Service has no container."
        }
        $code = (& docker inspect --format '{{.State.ExitCode}}' $id)
        if ($LASTEXITCODE -ne 0 -or $code -ne '0') {
            throw "One-shot service $Service did not exit successfully."
        }
        Write-Output "completed successfully: $Service"
    }

    function Get-EnvValue {
        param([string]$Name)

        $match = Get-Content -LiteralPath '.env' | Where-Object { $_ -match ("^{0}=" -f [regex]::Escape($Name)) } | Select-Object -First 1
        if (-not $match) {
            throw "$Name is missing from .env."
        }
        return $match.Substring($Name.Length + 1).Trim()
    }

    function Invoke-AdapterNode {
        param([string]$Script)

        $scriptBody = $Script -replace '(?m)^import Redis from "ioredis";', 'const Redis = globalThis.Redis;'
        $encodedScript = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($scriptBody))
        $runner = 'globalThis.Redis=(await import(String.fromCharCode(105,111,114,101,100,105,115))).default;const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;await new AsyncFunction(Buffer.from(process.env.CH_INFRA_SCRIPT,String.fromCharCode(98,97,115,101,54,52)).toString())()'
        & docker @appCompose exec -T -e ("CH_INFRA_SCRIPT={0}" -f $encodedScript) adapter node --input-type=module -e $runner
        if ($LASTEXITCODE -ne 0) {
            throw 'Adapter-side infrastructure probe failed.'
        }
    }

    foreach ($service in @('kong-database', 'operational-redis', 'kong', 'adapter')) {
        Wait-ServiceHealthy -ComposeArgs $appCompose -Service $service
    }
    Require-OneShotSuccess -ComposeArgs $appCompose -Service 'kong-migrations'

    foreach ($service in @('db', 'redis-cache', 'redis-queue', 'backend', 'frontend')) {
        Wait-ServiceHealthy -ComposeArgs $frappeCompose -Service $service -TimeoutSeconds 1200
    }
    foreach ($service in @('websocket', 'queue-short', 'queue-long', 'scheduler')) {
        Require-ServiceRunning -ComposeArgs $frappeCompose -Service $service
    }
    Require-OneShotSuccess -ComposeArgs $frappeCompose -Service 'site-init'

    $kongPort = Get-EnvValue -Name 'KONG_PROXY_HOST_PORT'
    $frappePort = Get-EnvValue -Name 'FRAPPE_HTTP_PORT'
    $healthResponse = Invoke-RestMethod -Uri "http://127.0.0.1:$kongPort/health" -TimeoutSec 10
    if ($healthResponse.ok -ne $true) {
        throw 'Kong did not return the Adapter health response.'
    }
    Write-Output "verified Kong-to-Adapter health route on port $kongPort"

    $frappeResponse = Invoke-RestMethod -Uri "http://127.0.0.1:$frappePort/api/method/frappe.ping" -TimeoutSec 10
    if ($frappeResponse.message -ne 'pong') {
        throw 'Frappe frontend ping returned an unexpected response.'
    }
    Write-Output "verified Frappe frontend on port $frappePort"

    Invoke-AdapterNode @'
import Redis from "ioredis";
const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true });
await redis.connect();
if (await redis.ping() !== "PONG") throw new Error("Operational Redis did not respond to PING");
await redis.quit();
'@
    Write-Output 'verified Adapter-to-operational-Redis connectivity'

    Invoke-AdapterNode @'
const response = await fetch(`${process.env.ERPNEXT_FRONTEND_URL}/api/method/frappe.ping`);
if (!response.ok) throw new Error(`Frappe ping returned HTTP ${response.status}`);
const body = await response.json();
if (body.message !== "pong") throw new Error("Frappe ping returned an unexpected response");
'@
    Write-Output 'verified Adapter-to-Frappe connectivity'

    $key = 'crispy-haven:infra-persistence:' + [guid]::NewGuid().ToString('N')
    Invoke-AdapterNode @"
import Redis from "ioredis";
const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true });
await redis.connect();
await redis.set("$key", "persisted", "EX", 300);
await redis.quit();
"@
    & docker @appCompose restart operational-redis
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not restart operational Redis for persistence verification.'
    }
    Wait-ServiceHealthy -ComposeArgs $appCompose -Service 'operational-redis'
    Invoke-AdapterNode @"
import Redis from "ioredis";
const redis = new Redis(process.env.REDIS_URL, { lazyConnect: true });
await redis.connect();
const value = await redis.get("$key");
await redis.del("$key");
await redis.quit();
if (value !== "persisted") throw new Error("Operational Redis data did not survive restart");
"@
    Write-Output 'verified operational Redis persistence across restart'

    & docker @frappeCompose restart db
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not restart the Frappe database for persistence verification.'
    }
    Wait-ServiceHealthy -ComposeArgs $frappeCompose -Service 'db' -TimeoutSeconds 180
    Wait-ServiceHealthy -ComposeArgs $frappeCompose -Service 'backend' -TimeoutSeconds 300
    Wait-ServiceHealthy -ComposeArgs $frappeCompose -Service 'frontend' -TimeoutSeconds 300

    $site = Get-EnvValue -Name 'FRAPPE_SITE_NAME'
    $apps = & docker @frappeCompose exec -T backend bench --site $site list-apps
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not read installed apps after the database restart.'
    }
    if (($apps -join "`n") -notmatch '(?m)^\s*crispy_haven(?:\s|$)') {
        throw 'crispy_haven was not installed after the database restart.'
    }
    Write-Output 'verified Frappe site and installed app after database restart'
}
finally {
    Pop-Location
}
