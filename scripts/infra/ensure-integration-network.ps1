$ErrorActionPreference = 'Stop'

. (Join-Path $PSScriptRoot 'common.ps1')

$network = 'crispy-haven-dev-integration'
$networks = docker network ls --format '{{.Name}}'
if ($LASTEXITCODE -ne 0) {
    throw 'Could not list Docker networks.'
}
if ($networks -contains $network) {
    return
}

docker network create --driver bridge $network
if ($LASTEXITCODE -ne 0) {
    throw "Could not create Docker network $network."
}
