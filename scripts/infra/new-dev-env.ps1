$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$example = Join-Path $repoRoot 'dev-backend\config\.env.example'
$destination = Join-Path $repoRoot '.env'
if (-not (Test-Path -LiteralPath $example)) {
    throw "Missing environment template: $example"
}
if (Test-Path -LiteralPath $destination) {
    throw 'A local .env already exists. It was not overwritten.'
}

function New-Secret {
    param(
        [int]$ByteCount = 32
    )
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

# Placeholders in dev-backend/config/.env.example and the local generator that
# resolves them. Every placeholder must be listed here, otherwise an unresolved
# placeholder would silently reach a container.
$generators = [ordered]@{
    '__GENERATE_KONG_PG_PASSWORD__'         = { New-Secret }
    '__GENERATE_OPERATIONAL_REDIS_PASSWORD__' = { New-Secret }
    '__GENERATE_FRAPPE_DB_PASSWORD__'       = { New-Secret }
    '__GENERATE_FRAPPE_ADMIN_PASSWORD__'    = { New-Secret }
    '__GENERATE_JWT_SECRET__'               = { New-Secret }
    # The Adapter's ERPNext API credentials. Frappe's own generate_keys() uses a
    # 15 character hash; 32 hexadecimal characters (128 bits) is used here.
    '__GENERATE_ERPNEXT_API_KEY__'          = { New-Secret }
    '__GENERATE_ERPNEXT_API_SECRET__'       = { New-Secret }
}

$content = Get-Content -LiteralPath $example -Raw
foreach ($placeholder in $generators.Keys) {
    $content = $content.Replace($placeholder, (& $generators[$placeholder]))
}

$unresolved = [regex]::Matches($content, '__GENERATE_[A-Z0-9_]+__') | ForEach-Object { $_.Value } | Select-Object -Unique
if ($unresolved) {
    throw "Unresolved placeholders remain in the generated .env: $($unresolved -join ', ')."
}

[System.IO.File]::WriteAllText($destination, $content, (New-Object System.Text.UTF8Encoding($false)))
Write-Output 'Created ignored local .env with generated development secrets.'
Write-Output 'The ERPNext API key and secret are provisioned onto the Frappe site by scripts/infra/up-frappe.ps1.'
