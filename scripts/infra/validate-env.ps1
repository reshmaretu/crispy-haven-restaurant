param(
    # Validate only the variables the Frappe stack needs.
    [ValidateSet('All', 'Frappe', 'Application')]
    [string]$Scope = 'All'
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

$envPath = Get-EnvFilePath -RepoRoot $repoRoot
if (-not (Test-Path -LiteralPath $envPath)) {
    throw 'No .env file found. Create it with scripts/infra/new-dev-env.ps1.'
}

$values = Read-EnvFile -Path $envPath

# Every variable both stacks require, and whether it must carry a real secret.
# MinimumLength mirrors the length Frappe itself uses when it generates API
# credentials (frappe.generate_hash(length=15)).
$required = [ordered]@{
    # Frappe stack
    'DB_PASSWORD'                = @{ Secret = $true;  Scope = @('Frappe', 'All'); MinLength = 16 }
    'SITE_ADMIN_PASSWORD'        = @{ Secret = $true;  Scope = @('Frappe', 'All'); MinLength = 16 }
    'FRAPPE_SITE_NAME'           = @{ Secret = $false; Scope = @('Frappe', 'All') }
    'ERPNEXT_VERSION'            = @{ Secret = $false; Scope = @('Frappe', 'All') }
    'CUSTOM_IMAGE'               = @{ Secret = $false; Scope = @('Frappe', 'All') }
    'CUSTOM_TAG'                 = @{ Secret = $false; Scope = @('Frappe', 'All') }
    # Shared between the stacks
    'ERPNEXT_SITE'               = @{ Secret = $false; Scope = @('Frappe', 'Application', 'All') }
    'ERPNEXT_WAREHOUSE'          = @{ Secret = $false; Scope = @('Frappe', 'Application', 'All') }
    'ERPNEXT_URL'                = @{ Secret = $false; Scope = @('Application', 'All') }
    'ERPNEXT_FRONTEND_URL'       = @{ Secret = $false; Scope = @('Application', 'All') }
    'ERPNEXT_API_KEY'            = @{ Secret = $true;  Scope = @('Application', 'All'); MinLength = 15 }
    'ERPNEXT_API_SECRET'         = @{ Secret = $true;  Scope = @('Application', 'All'); MinLength = 15 }
    'JWT_SECRET'                 = @{ Secret = $true;  Scope = @('Application', 'All'); MinLength = 16 }
    'JWT_ISSUER'                 = @{ Secret = $false; Scope = @('Application', 'All') }
    'JWT_KEY'                    = @{ Secret = $false; Scope = @('Application', 'All') }
    # Application stack only
    'KONG_PG_PASSWORD'           = @{ Secret = $true;  Scope = @('Application', 'All'); MinLength = 16 }
    'OPERATIONAL_REDIS_PASSWORD' = @{ Secret = $true;  Scope = @('Application', 'All'); MinLength = 16 }
    'KONG_PROXY_HOST_PORT'       = @{ Secret = $false; Scope = @('Application', 'All') }
    'KONG_ADMIN_HOST_PORT'       = @{ Secret = $false; Scope = @('Application', 'All') }
}

$problems = [System.Collections.Generic.List[string]]::new()

foreach ($name in $required.Keys) {
    $rule = $required[$name]
    if ($rule.Scope -notcontains $Scope) {
        continue
    }

    if (-not $values.Contains($name)) {
        $problems.Add("$name is missing from .env. Add it to dev-backend/config/.env.example and regenerate the file with scripts/infra/new-dev-env.ps1.")
        continue
    }

    $value = [string]$values[$name]
    if (Test-IsPlaceholderValue -Value $value) {
        $problems.Add("$name still holds a placeholder value. Regenerate the file with scripts/infra/new-dev-env.ps1.")
        continue
    }

    if ($rule.Secret) {
        $minimum = if ($rule.Contains('MinLength')) { [int]$rule.MinLength } else { 16 }
        if ($value.Length -lt $minimum) {
            # The value itself is never shown; only its length.
            $problems.Add("$name is too short to be a usable secret (length $($value.Length), minimum $minimum). Regenerate it with scripts/infra/new-dev-env.ps1.")
        }
    }
}

# The ERPNext site name and the Frappe site name must agree on a Frappe host
# or a combined deployment. The Application-only host needs ERPNEXT_SITE but
# does not need a local FRAPPE_SITE_NAME value.
if ($Scope -ne 'Application' -and $values.Contains('FRAPPE_SITE_NAME') -and $values.Contains('ERPNEXT_SITE')) {
    if ($values['FRAPPE_SITE_NAME'] -ne $values['ERPNEXT_SITE']) {
        $problems.Add("ERPNEXT_SITE ($($values['ERPNEXT_SITE'])) does not match FRAPPE_SITE_NAME ($($values['FRAPPE_SITE_NAME'])).")
    }
}

# The optional split-machine settings. They all have working defaults, so a
# missing value is not an error, but a value that is present must be usable.
$bindAddresses = @{
    'FRAPPE_HTTP_BIND_ADDRESS' = 'Frappe'
    'KONG_PROXY_BIND_ADDRESS'  = 'Application'
    'KONG_ADMIN_BIND_ADDRESS'  = 'Application'
}
foreach ($name in $bindAddresses.Keys) {
    if (-not $values.Contains($name)) {
        continue
    }
    $address = ([string]$values[$name]).Trim()
    if (-not $address) {
        $problems.Add("$name is empty. Use 127.0.0.1 to keep the port on this machine, or 0.0.0.0 to publish it on every network interface.")
        continue
    }
    $parsed = $null
    if (-not [System.Net.IPAddress]::TryParse($address, [ref]$parsed) -and $address -notin @('localhost')) {
        $problems.Add("$name is not a valid IP address or hostname. Use 127.0.0.1 or 0.0.0.0.")
        continue
    }
    if ($name -eq 'KONG_ADMIN_BIND_ADDRESS' -and -not (Test-IsLoopbackBindAddress -Address $address)) {
        $problems.Add('KONG_ADMIN_BIND_ADDRESS must be loopback-only (127.0.0.1, ::1, or localhost). Never publish the unauthenticated Kong Admin API to the LAN.')
    }
}

# The URLs the Adapter uses to reach ERPNext. A Docker service name only
# resolves inside the Compose network, so it is wrong the moment the Frappe
# stack runs on another machine.
foreach ($name in @('ERPNEXT_URL', 'ERPNEXT_FRONTEND_URL')) {
    if (-not $values.Contains($name)) {
        continue
    }
    $url = ([string]$values[$name]).Trim()
    if (-not $url) {
        $problems.Add("$name is empty. Use the Docker service name on a single machine, or the other machine's hotspot address in a split deployment.")
        continue
    }
    $uri = $null
    if (-not [System.Uri]::TryCreate($url, [System.UriKind]::Absolute, [ref]$uri)) {
        $problems.Add("$name is not an absolute URL.")
    }
}

# The image proxy allowlist must cover the host of ERPNEXT_FRONTEND_URL,
# otherwise the Adapter refuses to start.
if ($values.Contains('ERPNEXT_FRONTEND_URL') -and $values.Contains('APPROVED_IMAGE_PROXY_HOSTNAMES')) {
    $frontendUrl = ([string]$values['ERPNEXT_FRONTEND_URL']).Trim()
    $uri = $null
    if ([System.Uri]::TryCreate($frontendUrl, [System.UriKind]::Absolute, [ref]$uri)) {
        $allowed = @(
            ([string]$values['APPROVED_IMAGE_PROXY_HOSTNAMES']) -split ',' |
                ForEach-Object { $_.Trim() } |
                Where-Object { $_ }
        )
        if ($allowed.Count -gt 0 -and $uri.Host -notin $allowed) {
            $problems.Add("APPROVED_IMAGE_PROXY_HOSTNAMES does not list the host of ERPNEXT_FRONTEND_URL ($($uri.Host)). The Adapter refuses to start otherwise.")
        }
    }
}

if ($problems.Count -gt 0) {
    Write-Error ("The .env file is not usable:`n  - " + ($problems -join "`n  - "))
    throw 'Environment validation failed. Fix the variables listed above before starting the containers.'
}

Write-Output "Environment validation passed for scope '$Scope'."
