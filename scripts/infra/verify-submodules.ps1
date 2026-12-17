param(
    # Attempt to initialise the submodules before verifying them.
    [switch]$Init
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
. (Join-Path $PSScriptRoot 'common.ps1')

# The submodules the deployment depends on, with the file that must exist inside
# them once they are initialised. The nested frappe-ui submodule is included
# because the HRMS build copies it into the frontend assets.
$submodules = @(
    @{
        Path   = 'dev-backend/infrastructure/frappe/frappe_docker'
        Marker = 'compose.yaml'
        Label  = 'frappe_docker'
    },
    @{
        Path   = 'dev-backend/infrastructure/erpnext/apps/hrms'
        Marker = 'pyproject.toml'
        Label  = 'hrms'
    },
    @{
        Path   = 'dev-backend/infrastructure/erpnext/apps/hrms/frappe-ui'
        Marker = 'package.json'
        Label  = 'hrms/frappe-ui (nested)'
    }
)

function Get-PinnedGitlinkRevision {
    <#
    .SYNOPSIS
    Returns the gitlink revision recorded in the index for a submodule path.
    .DESCRIPTION
    The index is the source of truth for a pinned submodule revision. The repository
    is on an unborn branch, so the recorded commit cannot be read from HEAD.
    #>
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [Parameter(Mandatory = $true)][string]$Path
    )
    $entries = git -C $Root ls-files -s -- $Path
    if ($LASTEXITCODE -ne 0) {
        return $null
    }
    foreach ($entry in $entries) {
        # "160000 <sha> 0\t<path>"
        $parts = $entry -split '\s+'
        if ($parts.Count -ge 2 -and $parts[0] -eq '160000') {
            return $parts[1]
        }
    }
    return $null
}

function Get-CheckedOutRevision {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [Parameter(Mandatory = $true)][string]$Path
    )
    $revision = git -C (Join-Path $Root $Path) rev-parse HEAD 2>$null
    if ($LASTEXITCODE -ne 0) {
        return $null
    }
    return ($revision | Out-String).Trim()
}

if ($Init) {
    Write-Output 'Initializing submodules (recursive)...'
    & git -C $repoRoot submodule update --init --recursive
    Assert-LastExitCode -Message 'Could not initialize the pinned submodules.'
}

$problems = [System.Collections.Generic.List[string]]::new()

# The pinned frappe_docker revision is also recorded in a standalone file; it must
# agree with the gitlink, otherwise the two sources of truth have drifted.
$revisionFile = Join-Path $repoRoot 'dev-backend\infrastructure\frappe\FRAPPE_DOCKER_REVISION'
if (Test-Path -LiteralPath $revisionFile) {
    $recorded = (Get-Content -LiteralPath $revisionFile -Raw).Trim()
    $gitlink = Get-PinnedGitlinkRevision -Root $repoRoot -Path 'dev-backend/infrastructure/frappe/frappe_docker'
    if ($recorded -and $gitlink -and $recorded -ne $gitlink) {
        $problems.Add("FRAPPE_DOCKER_REVISION ($recorded) does not match the pinned gitlink ($gitlink).")
    }
}

foreach ($submodule in $submodules) {
    $relativePath = $submodule.Path
    $absolutePath = Join-Path $repoRoot ($relativePath -replace '/', '\')

    if (-not (Test-Path -LiteralPath $absolutePath)) {
        $problems.Add("$($submodule.Label) is missing at $relativePath. Run: git submodule update --init --recursive")
        continue
    }

    $marker = Join-Path $absolutePath $submodule.Marker
    if (-not (Test-Path -LiteralPath $marker)) {
        $problems.Add("$($submodule.Label) is not initialized (missing $($submodule.Marker)) at $relativePath. Run: git submodule update --init --recursive")
        continue
    }

    $pinned = Get-PinnedGitlinkRevision -Root $repoRoot -Path $relativePath
    $checkedOut = Get-CheckedOutRevision -Root $repoRoot -Path $relativePath

    if (-not $checkedOut) {
        $problems.Add("$($submodule.Label) at $relativePath is not a valid git checkout.")
        continue
    }

    if ($pinned -and $checkedOut -ne $pinned) {
        $problems.Add("$($submodule.Label) is at $checkedOut but the pinned revision is $pinned. Run: git submodule update --init --recursive")
        continue
    }

    Write-Output "$($submodule.Label): $checkedOut (pinned, verified)"
}

if ($problems.Count -gt 0) {
    Write-Error ("The pinned submodules are not ready:`n  - " + ($problems -join "`n  - "))
    throw 'Submodule verification failed. A fresh clone must not proceed with missing source dependencies.'
}

Write-Output 'All pinned submodules are initialized and at their intended revisions.'
