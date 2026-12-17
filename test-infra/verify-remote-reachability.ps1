param(
    [Parameter(Mandatory = $true)][string]$TargetHost,
    [Parameter(Mandatory = $true)][int]$KongPort,
    [Parameter(Mandatory = $true)][int]$FrappePort,
    [string]$OutputPath = (Join-Path $PSScriptRoot 'remote-reachability-evidence.json')
)

$ErrorActionPreference = 'Stop'

function Get-Ipv4Addresses {
    return @(
        Get-NetIPAddress -AddressFamily IPv4 |
            Where-Object { $_.IPAddress -ne '127.0.0.1' -and $_.IPAddress -notlike '169.254.*' } |
            ForEach-Object { $_.IPAddress }
    )
}

function Probe-Url {
    param([string]$Url)
    try {
        $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 15
        return @{
            url = $Url
            status = $response.StatusCode
            ok = ($response.StatusCode -eq 200)
        }
    } catch {
        return @{
            url = $Url
            status = $null
            ok = $false
            error = $_.Exception.Message
        }
    }
}

$os = Get-CimInstance Win32_OperatingSystem
$addresses = @(Get-Ipv4Addresses)
$kong = Probe-Url "http://$TargetHost`:$KongPort/health"
$frappe = Probe-Url "http://$TargetHost`:$FrappePort/api/method/frappe.ping"
$dockerVersion = $null
try {
    $dockerVersion = (& docker --version 2>&1 | Out-String).Trim()
} catch {
    $dockerVersion = "Docker unavailable: $($_.Exception.Message)"
}

$evidence = [ordered]@{
    probe_completed = $true
    client_hostname = $env:COMPUTERNAME
    client_ipv4_addresses = $addresses
    client_os = "$($os.Caption) $($os.Version)"
    docker_version = $dockerVersion
    target_host = $TargetHost
    kong = $kong
    frappe = $frappe
    separate_machine = (
        $addresses.Count -gt 0 -and
        $addresses -notcontains $TargetHost
    )
}

$evidence | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $OutputPath -Encoding UTF8
if (-not $kong.ok -or -not $frappe.ok) {
    throw "Remote reachability failed. Evidence: $OutputPath"
}

Write-Output "Remote reachability passed. Evidence: $OutputPath"
