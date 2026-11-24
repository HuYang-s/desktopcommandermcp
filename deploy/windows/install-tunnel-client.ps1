[CmdletBinding()]
param([ValidateSet('amd64','arm64')][string]$Architecture)
$ErrorActionPreference = 'Stop'
if (!$Architecture) {
    $native = $env:PROCESSOR_ARCHITEW6432
    if (!$native) { $native = $env:PROCESSOR_ARCHITECTURE }
    switch ($native.ToUpperInvariant()) {
        'AMD64' { $Architecture = 'amd64' }
        'ARM64' { $Architecture = 'arm64' }
        default { throw 'Unsupported Windows architecture.' }
    }
}
$version = 'v0.0.21'
$hashes = @{
    amd64 = '2faf80ae62b58485fcef534cd3f78cd8b82e71cb04d14c2a5c73dbb4eb6c575a'
    arm64 = '6cb625dbc7a9b0e5dc62e4844bd97f421dd88ec0bd135654c66abccd0aa01a5e'
}
$destination = Join-Path $PSScriptRoot 'tunnel-client'
if (Test-Path -LiteralPath $destination) { throw "Destination exists: $destination. Move the existing client before reinstalling." }
$zip = Join-Path ([IO.Path]::GetTempPath()) ('dc-tunnel-' + [Guid]::NewGuid().ToString('N') + '.zip')
$stage = Join-Path $PSScriptRoot ('.tunnel-stage-' + [Guid]::NewGuid().ToString('N'))
try {
    $url = "https://github.com/openai/tunnel-client/releases/download/$version/tunnel-client-$version-windows-$Architecture.zip"
    Invoke-WebRequest -Uri $url -OutFile $zip -UseBasicParsing
    $actual = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $hashes[$Architecture]) { throw 'Official tunnel client SHA256 mismatch.' }
    Expand-Archive -LiteralPath $zip -DestinationPath $stage
    if (!(Test-Path -LiteralPath (Join-Path $stage 'tunnel-client.exe') -PathType Leaf)) { throw 'Unexpected official archive layout.' }
    Move-Item -LiteralPath $stage -Destination $destination
    Write-Host "Installed verified official $version Windows $Architecture tunnel client."
} finally {
    Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
}
