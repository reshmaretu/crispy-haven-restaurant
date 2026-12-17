$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'common.ps1')

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$envPath = Join-Path $repoRoot '.env'
$configPath = Join-Path $repoRoot 'dev-backend\infrastructure\kong\kong.local.yml'
$secretLine = Get-Content -LiteralPath $envPath | Where-Object { $_ -match '^JWT_SECRET=' } | Select-Object -First 1
if (-not $secretLine) {
    throw 'JWT_SECRET is missing from .env.'
}
$secret = $secretLine.Substring('JWT_SECRET='.Length).Trim()
if (-not $secret -or $secret.StartsWith('__GENERATE_')) {
    throw 'Replace the JWT_SECRET placeholder in .env before importing Kong configuration.'
}

$source = Get-Content -LiteralPath $configPath -Raw
$escapedSecret = $secret.Replace('\', '\\').Replace('"', '\"')
$renderedContent = $source.Replace('secret: "${JWT_SECRET}"', ('secret: "' + $escapedSecret + '"'))
if ($renderedContent -eq $source -or $renderedContent.Contains('${JWT_SECRET}')) {
    throw 'Kong JWT secret placeholder was not rendered.'
}

# The extra browser origins. In a split-machine demo the kiosk and staff apps
# run on another laptop, so Kong has to accept those origins as well. The
# placeholder line is removed entirely when the list is empty so that the
# rendered configuration always parses.
$extraOrigins = @()
$allowedOrigins = (Get-EnvValue -Path $envPath -Name 'CH_ALLOWED_ORIGINS' -Default '').Trim()
if ($allowedOrigins) {
    foreach ($origin in ($allowedOrigins -split ',')) {
        $trimmed = $origin.Trim()
        if (-not $trimmed) {
            continue
        }
        $uri = $null
        if (-not [System.Uri]::TryCreate($trimmed, [System.UriKind]::Absolute, [ref]$uri)) {
            throw "CH_ALLOWED_ORIGINS contains an entry that is not an absolute URL: $trimmed"
        }
        if ($uri.Scheme -notin @('http', 'https')) {
            throw "CH_ALLOWED_ORIGINS contains an entry that is not an http or https URL: $trimmed"
        }
        $extraOrigins += $trimmed
    }
}

$originLines = if ($extraOrigins.Count -gt 0) {
    ($extraOrigins | ForEach-Object { "        - $_" }) -join "`n"
}
else {
    ''
}
$renderedContent = $renderedContent.Replace('        ${CH_EXTRA_ORIGINS}', $originLines)
if ($renderedContent.Contains('${CH_EXTRA_ORIGINS}')) {
    throw 'Kong extra origins placeholder was not rendered.'
}
if ($extraOrigins.Count -gt 0) {
    Write-Output "Kong will accept $($extraOrigins.Count) extra browser origin(s)."
}

Push-Location $repoRoot
$containerId = $null
$tempName = 'kong-config-' + [guid]::NewGuid().ToString('N') + '.yml'
$tempPath = Join-Path ([System.IO.Path]::GetTempPath()) $tempName
try {
    [System.IO.File]::WriteAllText($tempPath, $renderedContent, (New-Object System.Text.UTF8Encoding($false)))

    $composeArgs = @('compose', '--project-name', 'crispy-haven-application', '--project-directory', $repoRoot, '--env-file', '.env', '-f', 'dev-backend/infrastructure/compose/application.yaml')
    $health = $null
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $containerIds = & docker @composeArgs ps -q kong
        $dockerExitCode = $LASTEXITCODE
        if ($dockerExitCode -ne 0) {
            throw 'Could not inspect the Kong Compose service.'
        }
        $containerId = @($containerIds | Where-Object { $_ } | Select-Object -First 1)[0]
        if ($containerId) {
            $health = (& docker inspect --format '{{.State.Health.Status}}' $containerId 2>$null)
            if ($health -eq 'healthy') {
                break
            }
        }
        Start-Sleep -Seconds 2
    }
    if (-not $containerId -or $health -ne 'healthy') {
        throw 'Kong did not become healthy before configuration import.'
    }

    # The Admin API is always reached on the loopback address, even when the
    # proxy port is published on the whole network. The published port is
    # resolved from the container, so the address part is not relevant.
    $adminAddress = (& docker @composeArgs port kong 8001)
    if ($LASTEXITCODE -ne 0 -or $adminAddress -notmatch ':(\d+)$') {
        throw 'Could not resolve the Kong Admin API port.'
    }
    $adminPort = $Matches[1]
    $existingRoutes = Invoke-RestMethod -Uri "http://127.0.0.1:$adminPort/routes?size=1000" -TimeoutSec 10
    $existingRouteNames = @($existingRoutes.data | ForEach-Object { $_.name })
    # The expected route names are derived from the declarative configuration
    # that is about to be imported. A hand-maintained list drifts away from
    # the configuration file and then misreports a complete configuration as
    # a partial one, which would block every redeployment.
    $expectedRouteNames = @(Get-DeclarativeRouteNames -RenderedConfig $renderedContent)
    if ($expectedRouteNames.Count -eq 0) {
        throw 'The rendered Kong configuration does not declare any route.'
    }
    if ($existingRouteNames.Count -gt 0) {
        $missingRoutes = @($expectedRouteNames | Where-Object { $_ -notin $existingRouteNames })
        if ($missingRoutes.Count -gt 0) {
            throw ("Kong already has a partial route configuration; refusing a duplicate database import. " +
                "Missing routes: " + ($missingRoutes -join ', '))
        }

        # The routes are already there. The configuration still has to be
        # re-imported when the browser origins changed, because the CORS plugin
        # is part of the same declarative configuration.
        $expectedOrigins = @(
            'http://localhost:8080',
            'http://127.0.0.1:8080',
            'http://localhost:8081',
            'http://127.0.0.1:8081'
        ) + $extraOrigins
        $currentOrigins = @()
        try {
            $plugins = Invoke-RestMethod -Uri "http://127.0.0.1:$adminPort/plugins?name=cors" -TimeoutSec 10
            $corsPlugin = @($plugins.data) | Where-Object { $_.name -eq 'cors' } | Select-Object -First 1
            if ($corsPlugin -and $corsPlugin.config) {
                $currentOrigins = @($corsPlugin.config.origins)
            }
        }
        catch {
            $currentOrigins = @()
        }

        $originsMatch = ($currentOrigins.Count -eq $expectedOrigins.Count) -and
            (@($expectedOrigins | Where-Object { $_ -notin $currentOrigins }).Count -eq 0)
        if ($originsMatch) {
            Write-Output 'Kong route configuration is already present; skipping duplicate database import.'
            return
        }
        Write-Output 'The browser origins in .env differ from the imported Kong configuration; re-importing it.'
    }

    docker cp $tempPath ("{0}:/tmp/{1}" -f $containerId, $tempName)
    if ($LASTEXITCODE -ne 0) {
        throw 'Could not copy the rendered Kong configuration into the container.'
    }
    & docker @composeArgs exec -T kong kong config parse ("/tmp/{0}" -f $tempName)
    if ($LASTEXITCODE -ne 0) {
        throw 'Rendered Kong configuration did not parse; import was skipped.'
    }
    & docker @composeArgs exec -T kong kong config db_import ("/tmp/{0}" -f $tempName)
    if ($LASTEXITCODE -ne 0) {
        throw 'Kong database configuration import failed.'
    }
    & docker @composeArgs restart kong
    if ($LASTEXITCODE -ne 0) {
        throw 'Kong database import succeeded, but Kong could not be restarted to load the routes.'
    }
    $health = $null
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        $health = (& docker inspect --format '{{.State.Health.Status}}' $containerId 2>$null)
        if ($health -eq 'healthy') {
            break
        }
        Start-Sleep -Seconds 2
    }
    if ($health -ne 'healthy') {
        throw 'Kong did not become healthy after loading the imported routes.'
    }
}
finally {
    if ($containerId) {
        & docker compose --project-name crispy-haven-application --project-directory $repoRoot --env-file .env -f dev-backend/infrastructure/compose/application.yaml exec -T --user 0 kong rm -f ("/tmp/{0}" -f $tempName)
        if ($LASTEXITCODE -ne 0) {
            throw 'Could not remove the temporary Kong configuration from the container.'
        }
    }
    if (Test-Path -LiteralPath $tempPath) {
        Remove-Item -LiteralPath $tempPath -Force
    }
    Pop-Location
}
