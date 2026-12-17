# Shared helpers for the Crispy Haven infrastructure scripts.
#
# Dot-source this file:  . (Join-Path $PSScriptRoot 'common.ps1')
#
# Nothing here prints a secret value. Helpers that report configuration only report
# variable names and lengths.

# ---------------------------------------------------------------------------
# Native command shims
#
# Windows PowerShell 5.1 turns a native command's stderr into a terminating
# NativeCommandError whenever $ErrorActionPreference is 'Stop'. Whether that
# happens depends on how the script's output is consumed: in an interactive
# console the stderr text is merely printed, but when the output is redirected
# to a file or a pipe - which is how the deployment scripts are run by the
# tooling and by CI - the stderr lines arrive as error records and abort the
# script.
#
# 'docker compose build' writes its progress to stderr and still exits 0, so
# this aborted a build that had actually succeeded. The same applies to
# 'docker compose up', 'docker compose logs' and 'git submodule update'.
#
# The two shims below run the real executables with $ErrorActionPreference
# relaxed to 'Continue' for the duration of the call only. The command's
# stdout, stderr and exit code are unchanged, so callers that capture stdout
# or test $LASTEXITCODE keep working exactly as before.
# ---------------------------------------------------------------------------

function Invoke-NativeTool {
    <#
    .SYNOPSIS
    Runs a native executable with PowerShell's error-stream handling relaxed.
    .DESCRIPTION
    The executable is resolved from PATH as an Application so that the shim can
    never call itself. The helper deliberately declares no parameters: the tool
    name is the first element of $args and the remaining elements are the
    command arguments, so switches such as -d are never mistaken for a
    parameter of this helper.
    #>
    $toolName = [string]$args[0]
    $toolArguments = @()
    if ($args.Count -gt 1) {
        $toolArguments = @($args[1..($args.Count - 1)])
    }

    $tool = Get-Command -Name $toolName -CommandType Application -ErrorAction SilentlyContinue |
        Select-Object -First 1
    if (-not $tool) {
        throw "The $toolName executable was not found on PATH."
    }

    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $tool.Source @toolArguments
    }
    finally {
        $ErrorActionPreference = $previous
    }
}

function docker {
    <#
    .SYNOPSIS
    A transparent wrapper around docker.exe that neutralises the Windows
    PowerShell 5.1 native-stderr trap. See Invoke-NativeTool.
    #>
    Invoke-NativeTool 'docker' @args
}

function git {
    <#
    .SYNOPSIS
    A transparent wrapper around git.exe that neutralises the Windows PowerShell
    5.1 native-stderr trap. See Invoke-NativeTool.
    #>
    Invoke-NativeTool 'git' @args
}

function Get-RepositoryRoot {
    param([Parameter(Mandatory = $true)][string]$ScriptRoot)
    return (Resolve-Path (Join-Path $ScriptRoot '..\..')).Path
}

function Get-EnvFilePath {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)
    return Join-Path $RepoRoot '.env'
}

function Read-EnvFile {
    <#
    .SYNOPSIS
    Parses a .env file into an ordered dictionary.
    .DESCRIPTION
    Values are returned verbatim; the caller must not print them. Comments and blank
    lines are ignored. A leading "export " is tolerated.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Path
    )

    $values = [ordered]@{}
    if (-not (Test-Path -LiteralPath $Path)) {
        return $values
    }

    foreach ($line in Get-Content -LiteralPath $Path) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith('#')) {
            continue
        }
        if ($trimmed.StartsWith('export ')) {
            $trimmed = $trimmed.Substring('export '.Length).Trim()
        }
        $separator = $trimmed.IndexOf('=')
        if ($separator -lt 1) {
            continue
        }
        $name = $trimmed.Substring(0, $separator).Trim()
        $value = $trimmed.Substring($separator + 1).Trim()
        if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        if ($value.Length -ge 2 -and $value.StartsWith("'") -and $value.EndsWith("'")) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        if ($name) {
            $values[$name] = $value
        }
    }
    return $values
}

function Get-EnvValue {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Name,
        [string]$Default = ''
    )
    $values = Read-EnvFile -Path $Path
    if ($values.Contains($Name)) {
        return $values[$Name]
    }
    return $Default
}

function Test-IsPlaceholderValue {
    <#
    .SYNOPSIS
    True when a value is an unresolved generator placeholder or a legacy literal
    placeholder rather than a real credential.
    #>
    param([string]$Value)
    if ($null -eq $Value) {
        return $true
    }
    $trimmed = $Value.Trim()
    if (-not $trimmed) {
        return $true
    }
    if ($trimmed -match '^__GENERATE_[A-Z0-9_]+__$') {
        return $true
    }
    if ($trimmed -match '(?i)placeholder') {
        return $true
    }
    if ($trimmed -match '^(changeme|change_me|replace[-_]?me|todo|x{3,})$') {
        return $true
    }
    return $false
}

function Assert-LastExitCode {
    <#
    .SYNOPSIS
    Aborts the current script when the last native command failed.
    .DESCRIPTION
    Acceptance criterion 4: a failed stage must stop the deployment sequence rather
    than letting the next stage run.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [int]$ExitCode = $LASTEXITCODE
    )
    if ($ExitCode -ne 0) {
        throw "$Message (exit code $ExitCode)"
    }
}

function Invoke-Checked {
    <#
    .SYNOPSIS
    Runs a native command and throws when it fails.
    .DESCRIPTION
    The command runs with $ErrorActionPreference relaxed to 'Continue' so that a
    native command's stderr cannot terminate the script under Windows PowerShell
    5.1. Success is decided by the native exit code alone.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Message,
        [Parameter(Mandatory = $true)][scriptblock]$Command
    )
    $previous = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        & $Command
    }
    finally {
        $ErrorActionPreference = $previous
    }
    Assert-LastExitCode -Message $Message
}

function Get-ContainerName {
    <#
    .SYNOPSIS
    Resolves the real Docker container name for a Compose service.
    .DESCRIPTION
    Compose does not name a container "<project>-<service>"; it appends a
    replica index, so the container for service "site-init" in project
    "crispy-haven-frappe" is "crispy-haven-frappe-site-init-1". Inspecting
    the un-suffixed name fails, which used to make the readiness waits
    report an empty state instead of the container's real state.

    The name filter is a substring match, so a service called "queue" also
    matches "queue-long-1". The result is therefore filtered to names that
    are exactly "<project>-<service>" or that continue with "-<index>".
    #>
    param(
        [Parameter(Mandatory = $true)][string]$ComposeProject,
        [Parameter(Mandatory = $true)][string]$Service
    )
    $prefix = "$ComposeProject-$Service"
    $names = docker ps -a --filter "name=$prefix" --format '{{.Names}}' 2>$null
    if ($LASTEXITCODE -ne 0) {
        return $null
    }
    foreach ($name in @($names)) {
        $candidate = ([string]$name).Trim()
        if (-not $candidate) {
            continue
        }
        if ($candidate -eq $prefix -or $candidate.StartsWith("$prefix-")) {
            return $candidate
        }
    }
    return $null
}

function Get-ContainerState {
    <#
    .SYNOPSIS
    Returns the state of a container in a Compose project, or $null when absent.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$ComposeProject,
        [Parameter(Mandatory = $true)][string]$Service
    )
    $container = Get-ContainerName -ComposeProject $ComposeProject -Service $Service
    if (-not $container) {
        return $null
    }
    $state = docker inspect --format '{{.State.Status}}' $container 2>$null
    if ($LASTEXITCODE -ne 0) {
        return $null
    }
    return ($state | Out-String).Trim()
}

function Get-ContainerExitCode {
    param(
        [Parameter(Mandatory = $true)][string]$ComposeProject,
        [Parameter(Mandatory = $true)][string]$Service
    )
    $container = Get-ContainerName -ComposeProject $ComposeProject -Service $Service
    if (-not $container) {
        return $null
    }
    $code = docker inspect --format '{{.State.ExitCode}}' $container 2>$null
    if ($LASTEXITCODE -ne 0) {
        return $null
    }
    return [int](($code | Out-String).Trim())
}

function Wait-ContainerExit {
    <#
    .SYNOPSIS
    Waits for a one-shot container to exit and returns its exit code.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$ComposeProject,
        [Parameter(Mandatory = $true)][string]$Service,
        [int]$TimeoutSeconds = 900
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $state = Get-ContainerState -ComposeProject $ComposeProject -Service $Service
        if ($state -eq 'exited') {
            return Get-ContainerExitCode -ComposeProject $ComposeProject -Service $Service
        }
        # Any other state - including "container not created yet" - means the
        # one-shot container has not finished. Keep waiting until the timeout
        # instead of failing early on a container that has not appeared yet.
        Start-Sleep -Seconds 3
    }
    return $null
}

function Wait-ContainerHealthy {
    <#
    .SYNOPSIS
    Waits until a Compose service reports the healthy state.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$ComposeProject,
        [Parameter(Mandatory = $true)][string]$Service,
        [int]$TimeoutSeconds = 600
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        $container = Get-ContainerName -ComposeProject $ComposeProject -Service $Service
        if (-not $container) {
            Start-Sleep -Seconds 3
            continue
        }
        $health = docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' $container 2>$null
        if ($LASTEXITCODE -eq 0) {
            $value = ($health | Out-String).Trim()
            if ($value -eq 'healthy') {
                return $true
            }
        }
        Start-Sleep -Seconds 3
    }
    return $false
}

function Wait-HttpOk {
    <#
    .SYNOPSIS
    Waits until a URL answers with a 2xx/3xx status code.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$TimeoutSeconds = 300
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Get-Date) -lt $deadline) {
        try {
            $response = Invoke-WebRequest -Uri $Url -Method Get -UseBasicParsing -TimeoutSec 10 -MaximumRedirection 0 -ErrorAction Stop
            if ([int]$response.StatusCode -lt 400) {
                return $true
            }
        }
        catch {
            $status = $null
            if ($_.Exception.Response) {
                $status = [int]$_.Exception.Response.StatusCode
            }
            if ($null -ne $status -and $status -lt 400) {
                return $true
            }
        }
        Start-Sleep -Seconds 3
    }
    return $false
}

function Invoke-JsonRequest {
    <#
    .SYNOPSIS
    Performs an HTTP GET and returns the status code and the body, even when
    the server answers with an error status code.

    .DESCRIPTION
    Windows PowerShell 5.1 turns any 4xx/5xx answer into a terminating
    WebException, and the response body is not available through
    Exception.Response.Content - it has to be read from the response stream.
    This helper always returns the real status code and the real body so that
    a caller can assert on an expected error response (for example the 503 the
    Adapter answers while the business workflows are disabled).
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Url,
        [int]$TimeoutSeconds = 30
    )
    $request = [System.Net.WebRequest]::Create($Url)
    $request.Method = 'GET'
    $request.Timeout = $TimeoutSeconds * 1000
    $request.ReadWriteTimeout = $TimeoutSeconds * 1000
    $request.AllowAutoRedirect = $false
    try {
        $response = $request.GetResponse()
    }
    catch [System.Net.WebException] {
        if (-not $_.Exception.Response) {
            throw $_.Exception
        }
        $response = $_.Exception.Response
    }
    try {
        $stream = $response.GetResponseStream()
        $reader = New-Object System.IO.StreamReader($stream)
        try {
            $body = $reader.ReadToEnd()
        }
        finally {
            $reader.Dispose()
            $stream.Dispose()
        }
        return [pscustomobject]@{
            StatusCode = [int]$response.StatusCode
            Body       = $body
        }
    }
    finally {
        $response.Close()
    }
}

function Get-DeclarativeRouteNames {
    <#
    .SYNOPSIS
    Returns the route names declared in a rendered Kong declarative
    configuration.

    .DESCRIPTION
    The Kong configuration is a service with a "routes:" block whose entries
    are "- name: <route>". The route names are read from that block instead of
    from a hand-maintained list, so the check stays correct when the
    configuration file changes. Route entries are the only "- name:" entries
    between the "routes:" key and the next key at the same indentation level.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$RenderedConfig
    )
    $names = @()
    $lines = $RenderedConfig -split "`r?`n"
    $inRoutes = $false
    $routesIndent = 0
    foreach ($line in $lines) {
        if (-not $line.Trim()) {
            continue
        }
        $indent = $line.Length - $line.TrimStart().Length
        if ($line -match '^\s*routes:\s*$') {
            $inRoutes = $true
            $routesIndent = $indent
            continue
        }
        if (-not $inRoutes) {
            continue
        }
        # A key at the same indentation as "routes:" ends the block.
        if ($line -match '^\s*[A-Za-z_][A-Za-z0-9_]*:' -and $indent -le $routesIndent) {
            break
        }
        if ($line -match '^\s*-\s*name:\s*(.+?)\s*$') {
            $names += $Matches[1].Trim('"').Trim("'")
        }
    }
    return $names
}

function Get-FrappeSiteName {
    param([Parameter(Mandatory = $true)][string]$EnvPath)
    $site = Get-EnvValue -Path $EnvPath -Name 'FRAPPE_SITE_NAME'
    if (-not $site) {
        throw 'FRAPPE_SITE_NAME is required in .env.'
    }
    if ($site -match '[\s;&|]') {
        throw 'FRAPPE_SITE_NAME has an invalid value.'
    }
    return $site
}

function Invoke-FrappeBench {
    <#
    .SYNOPSIS
    Runs a bench command inside the Frappe backend container of the site.
    .DESCRIPTION
    Acceptance criterion 4: a non-zero bench exit code aborts the sequence.
    #>
    param(
        [Parameter(Mandatory = $true)][string[]]$ComposeArgs,
        [Parameter(Mandatory = $true)][string]$Site,
        [Parameter(Mandatory = $true)][string[]]$BenchArguments,
        [string]$FailureMessage = 'The bench command failed.'
    )
    $output = & docker @ComposeArgs exec -T backend bench --site $Site @BenchArguments 2>&1
    $exitCode = $LASTEXITCODE
    $output | ForEach-Object { Write-Output $_ }
    if ($exitCode -ne 0) {
        # The caller usually pipes this helper's output to Out-Null, which would
        # hide the underlying bench error. Write it to stderr as well so the
        # real cause is always visible, then abort the deployment.
        foreach ($line in @($output)) {
            [Console]::Error.WriteLine([string]$line)
        }
        throw "$FailureMessage (exit code $exitCode)"
    }
    return $output
}

function Invoke-ScriptStep {
    <#
    .SYNOPSIS
    Runs a sibling PowerShell script as a deployment stage.
    .DESCRIPTION
    Acceptance criterion 4: a failed stage must stop the sequence.

    $LASTEXITCODE must NOT be used to judge a PowerShell script. It reflects the
    last *native* command, so a script that runs no native command inherits a
    stale value from the caller and a successful stage is reported as a failure.
    A terminating error inside the called script propagates to the caller, so this
    helper re-throws it with the stage name attached.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$FailureMessage,
        [hashtable]$Parameters = @{}
    )
    if (-not (Test-Path -LiteralPath $Path)) {
        throw "Missing stage script: $Path"
    }
    try {
        & $Path @Parameters
    }
    catch {
        throw "$FailureMessage`n$($_.Exception.Message)"
    }
}

function Get-BackendComposeArgs {
    <#
    .SYNOPSIS
    Returns the Compose argument array for the Frappe stack.
    .DESCRIPTION
    The Compose argument list itself lives in frappe-compose.ps1; this wrapper only
    locates it. $ScriptRoot is passed in explicitly because $PSScriptRoot is not
    reliable inside a dot-sourced function.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        [Parameter(Mandatory = $true)][string]$ScriptRoot,
        [string]$EnvFile
    )
    $composeScript = Join-Path $ScriptRoot 'frappe-compose.ps1'
    if (-not (Test-Path -LiteralPath $composeScript)) {
        throw "Missing Compose helper: $composeScript"
    }
    . $composeScript
    return Get-FrappeComposeArgs -RepoRoot $RepoRoot -EnvFile $EnvFile
}

function Test-InfrastructureOnly {
    <#
    .SYNOPSIS
    True when the Adapter runs in infrastructure-only mode.
    .DESCRIPTION
    In infrastructure-only mode every /api/v1 business route answers 503 and the
    Adapter does not need to reach ERPNext. This is what makes the application
    stack deployable on a machine that does not run the Frappe stack, and before
    the Frappe stack has been deployed at all.

    When the business APIs are enabled the Adapter must be able to authenticate
    against ERPNext, and the deployment fails loudly if it cannot.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$EnvPath
    )
    $value = Get-EnvValue -Path $EnvPath -Name 'CH_INFRASTRUCTURE_ONLY' -Default 'true'
    return ($value.Trim().ToLowerInvariant() -eq 'true')
}

function Get-BindAddress {
    <#
    .SYNOPSIS
    Returns the address a published port binds to.
    .DESCRIPTION
    The default is the loopback address, so nothing is reachable from another
    machine. Set the bind address to 0.0.0.0 to publish the port on every
    network interface, which is what the split-machine demo topology needs.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$EnvPath,
        [Parameter(Mandatory = $true)][string]$Name,
        [string]$Default = '127.0.0.1'
    )
    $value = Get-EnvValue -Path $EnvPath -Name $Name -Default $Default
    if (-not $value) {
        return $Default
    }
    return $value.Trim()
}

function Test-IsLoopbackBindAddress {
    <#
    .SYNOPSIS
    True when the bind address only accepts connections from this machine.
    #>
    param([string]$Address)
    if (-not $Address) {
        return $true
    }
    return ($Address.Trim() -in @('127.0.0.1', 'localhost', '::1'))
}

function Get-LanIpAddresses {
    <#
    .SYNOPSIS
    Returns the IPv4 addresses of this machine's active, non-loopback adapters.
    .DESCRIPTION
    On a demo laptop joined to a mobile hotspot this is the address the other
    laptops use to reach the published ports. The addresses are not secret.
    #>
    try {
        $addresses = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces() |
            Where-Object { $_.OperationalStatus -eq 'Up' } |
            ForEach-Object { $_.GetIPProperties().UnicastAddresses } |
            Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork } |
            ForEach-Object { $_.Address.ToString() } |
            Where-Object { $_ -notlike '127.*' }
        return @($addresses | Sort-Object -Unique)
    }
    catch {
        return @()
    }
}
