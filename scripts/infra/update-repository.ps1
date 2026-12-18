param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('Frappe', 'Application')]
    [string]$Scope,

    # Supply the exact 40-character commit SHA announced for the first GitHub update.
    [string]$ExpectedCommit = ''
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

if (-not (Test-Path -LiteralPath (Join-Path $repoRoot '.git'))) {
    throw "This directory is not the Crispy Haven Git working tree: $repoRoot"
}

if ($ExpectedCommit -and $ExpectedCommit -notmatch '^[0-9a-fA-F]{40}$') {
    throw 'ExpectedCommit must be the full 40-character Git commit SHA.'
}

Push-Location $repoRoot
try {
    $branch = (& git branch --show-current 2>&1 | Out-String).Trim()
    Assert-LastExitCode -Message 'Could not determine the current Git branch.'
    if ($branch -ne 'main') {
        throw "Expected branch 'main', but this checkout is on '$branch'. Switch to main deliberately before updating."
    }

    $upstream = (& git rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>$null | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $upstream -ne 'origin/main') {
        throw "Expected main to track origin/main; found '$upstream'. Configure the intended upstream before updating."
    }

    $before = @(& git status --porcelain --untracked-files=normal)
    Assert-LastExitCode -Message 'Could not inspect the Git working tree.'
    if ($before.Count -gt 0) {
        $summary = ($before | Select-Object -First 12) -join [Environment]::NewLine
        throw ("Refusing to update a dirty working tree. Preserve or resolve these local changes first; nothing was stashed or discarded:" + [Environment]::NewLine + $summary)
    }

    Write-Output "Updating clean '$branch' from origin/main using fast-forward only..."
    & git fetch --prune origin
    Assert-LastExitCode -Message 'Git fetch failed; the working tree was not advanced.'

    $remoteCommit = (& git rev-parse origin/main | Out-String).Trim()
    Assert-LastExitCode -Message 'Could not determine the fetched origin/main commit.'
    if ($ExpectedCommit -and $remoteCommit -ne $ExpectedCommit.ToLowerInvariant()) {
        throw "Fetched origin/main at $remoteCommit, not the required commit $ExpectedCommit. The local branch was not advanced."
    }

    & git merge --ff-only origin/main
    Assert-LastExitCode -Message 'Fast-forward update failed. Resolve the branch divergence deliberately; no merge commit was created.'

    if ($Scope -eq 'Frappe') {
        Write-Output 'Synchronizing and initializing the repository-pinned Frappe/HRMS submodules...'
        & git submodule sync --recursive
        Assert-LastExitCode -Message 'Could not synchronize submodule URLs.'

        & git submodule update --init --recursive
        Assert-LastExitCode -Message 'Could not update the pinned submodules.'

        Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'verify-submodules.ps1') -FailureMessage 'Pinned submodule verification failed.'
    }
    else {
        Write-Output 'Application scope: Frappe/HRMS submodules are not required on this machine.'
    }

    Invoke-ScriptStep -Path (Join-Path $PSScriptRoot 'validate-env.ps1') -Parameters @{ Scope = $Scope } -FailureMessage "The local .env is not valid for the $Scope stack."

    $actualCommit = (& git rev-parse HEAD | Out-String).Trim()
    Assert-LastExitCode -Message 'Could not determine the updated commit SHA.'

    if ($ExpectedCommit -and $actualCommit -ne $ExpectedCommit.ToLowerInvariant()) {
        throw "Updated to $actualCommit, but the required commit is $ExpectedCommit. Do not deploy until both laptops are aligned."
    }

    $after = @(& git status --porcelain --untracked-files=normal)
    Assert-LastExitCode -Message 'Could not verify the post-update working tree.'
    if ($after.Count -gt 0) {
        $summary = ($after | Select-Object -First 12) -join [Environment]::NewLine
        throw ("The repository is not clean after updating. Inspect the local changes before deploying:" + [Environment]::NewLine + $summary)
    }

    Write-Output ''
    Write-Output 'Repository update verified.'
    Write-Output "Scope: $Scope"
    Write-Output "Branch: $branch"
    Write-Output "Commit: $actualCommit"
    if ($Scope -eq 'Frappe') {
        Write-Output 'Next command: .\scripts\infra\up-frappe.ps1'
    }
    else {
        Write-Output 'Next command: .\scripts\infra\up-application.ps1'
    }
}
finally {
    Pop-Location
}
