param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('KongAdapter', 'ERPNext', 'Kiosk', 'Cashier', 'KDS', 'StatusBoard')]
    [string]$Component,
    [string]$RepositoryRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
    [string]$EnvFile,
    [string]$OutputPath
)

$ErrorActionPreference = 'Stop'
$componentRoot = switch ($Component) {
    'KongAdapter' { Join-Path $RepositoryRoot 'dev-backend\adapter' }
    'ERPNext' { $RepositoryRoot }
    'Kiosk' { Join-Path $RepositoryRoot 'apps\kiosk' }
    'Cashier' { Join-Path $RepositoryRoot 'apps\cashier' }
    'KDS' { Join-Path $RepositoryRoot 'apps\kds' }
    'StatusBoard' { Join-Path $RepositoryRoot 'apps\status-board' }
}
if (-not $OutputPath) {
    $OutputPath = Join-Path $PSScriptRoot ("clean-machine-$Component-evidence.json")
}

function Invoke-Checked {
    param([string]$Name, [scriptblock]$Command)
    $output = @(& $Command 2>&1)
    $exitCode = $LASTEXITCODE
    if ($exitCode -ne 0) {
        throw "$Name failed with exit code ${exitCode}:`n$($output -join "`n")"
    }
    return @{
        name = $Name
        exit_code = $exitCode
        output = (($output | ForEach-Object { "$_" }) -join "`n")
    }
}

$os = Get-CimInstance Win32_OperatingSystem
$ipv4 = @(
    Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' } |
        ForEach-Object { $_.IPAddress }
)
$script:results = [System.Collections.Generic.List[object]]::new()

function Add-Checked {
    param([string]$Name, [scriptblock]$Command)
    $script:results.Add((Invoke-Checked -Name $Name -Command $Command))
}

Add-Checked -Name 'Node version' -Command { node --version }
Add-Checked -Name 'npm version' -Command { npm --version }
Add-Checked -Name 'Git version' -Command { git --version }
if ($Component -in @('KongAdapter', 'ERPNext')) {
    Add-Checked -Name 'Docker version' -Command { docker --version }
    Add-Checked -Name 'Docker Compose version' -Command { docker compose version }
}

switch ($Component) {
    'KongAdapter' {
        Set-Location $componentRoot
        Add-Checked -Name 'Adapter clean install' -Command { npm ci }
        Add-Checked -Name 'Adapter tests' -Command { npm test }
        Set-Location $RepositoryRoot
        $composeArgs = @(
            'compose',
            '-f', 'dev-backend/infrastructure/compose/application.yaml',
            'config', '--quiet'
        )
        if ($EnvFile) { $composeArgs = @('compose', '--env-file', $EnvFile, '-f', 'dev-backend/infrastructure/compose/application.yaml', 'config', '--quiet') }
        Add-Checked -Name 'Kong + Adapter compose config' -Command { docker @composeArgs }
    }
    'ERPNext' {
        Set-Location $RepositoryRoot
        Add-Checked -Name 'ERPNext external reachability full cycle' -Command {
            & (Join-Path $RepositoryRoot 'test-infra\run-m5-full-cycle.ps1') -ExternalReachabilityProbe
        }
    }
    'Kiosk' {
        Set-Location $componentRoot
        Add-Checked -Name 'Kiosk clean install' -Command { npm ci }
        Add-Checked -Name 'Kiosk tests' -Command { npm test }
        Add-Checked -Name 'Kiosk build' -Command { npm run build }
    }
    'Cashier' {
        Set-Location $componentRoot
        Add-Checked -Name 'Cashier clean install' -Command { npm ci }
        Add-Checked -Name 'Cashier build' -Command { npm run build }
        Add-Checked -Name 'Cashier browser tests' -Command { npm run test:e2e }
    }
    'KDS' {
        Set-Location $componentRoot
        Add-Checked -Name 'KDS clean install' -Command { npm ci }
        Add-Checked -Name 'KDS build' -Command { npm run build }
        Add-Checked -Name 'KDS browser tests' -Command { npm run test:e2e }
    }
    'StatusBoard' {
        Set-Location $componentRoot
        Add-Checked -Name 'Status Board clean install' -Command { npm ci }
        Add-Checked -Name 'Status Board tests' -Command { npm test }
        Add-Checked -Name 'Status Board build' -Command { npm run build }
    }
}

$evidence = [ordered]@{
    probe_completed = $true
    component = $Component
    hostname = $env:COMPUTERNAME
    ipv4_addresses = $ipv4
    operating_system = "$($os.Caption) $($os.Version)"
    repository_root = $RepositoryRoot
    results = @($script:results)
}
$evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding UTF8
Write-Output "Clean-machine evidence saved: $OutputPath"
