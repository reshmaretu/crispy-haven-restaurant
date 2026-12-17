param(
    [Parameter(Mandatory = $true)][string]$ProjectName,
    [string]$OutputPath = (Join-Path $PSScriptRoot 'backend-deployment-evidence.json')
)

$ErrorActionPreference = 'Stop'

function Invoke-DockerCapture {
    param([string[]]$Arguments)
    $output = @(& docker @Arguments 2>&1)
    $exitCode = $LASTEXITCODE
    return @{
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
$dockerVersion = Invoke-DockerCapture @('--version')
$composeVersion = Invoke-DockerCapture @('compose', 'version')
$ps = Invoke-DockerCapture @('compose', '--project-name', $ProjectName, 'ps', '--all')
$logs = Invoke-DockerCapture @('compose', '--project-name', $ProjectName, 'logs', '--no-color')

$evidence = [ordered]@{
    probe_completed = $true
    hostname = $env:COMPUTERNAME
    ipv4_addresses = $ipv4
    operating_system = "$($os.Caption) $($os.Version)"
    docker_version = $dockerVersion
    compose_version = $composeVersion
    project_name = $ProjectName
    compose_ps = $ps
    compose_logs = $logs
}

$evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $OutputPath -Encoding UTF8
if ($dockerVersion.exit_code -ne 0 -or $composeVersion.exit_code -ne 0 -or $ps.exit_code -ne 0) {
    throw "Backend deployment evidence collection failed. Evidence: $OutputPath"
}

Write-Output "Backend deployment evidence saved: $OutputPath"
