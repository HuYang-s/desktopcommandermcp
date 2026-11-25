[CmdletBinding()]
param([string]$ProjectRoot, [string]$TunnelClient, [switch]$TestCredentialStore)
$ErrorActionPreference = 'Stop'
if (-not $ProjectRoot) { $ProjectRoot = Join-Path $PSScriptRoot '../..' }
if ($env:OS -ne 'Windows_NT') { throw 'This acceptance script requires Windows.' }
Push-Location -LiteralPath (Resolve-Path -LiteralPath $ProjectRoot).Path
try {
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw 'Build failed.' }
    $tests = @('test-command-environment.js','test-config-atomic-write.js','test-offline-startup.js','test-stdio-integrity.js','test-stdio-backpressure.js','test-managed-shutdown.js','test-node-local-lifecycle.js','test-node-local-output-budget.js','test-search-managed-shutdown.js','test-search-session-budget.js','test-active-session-budget.js','test-completed-session-budget.js','test-terminate-process-tree.js','test-tunnel-worker-env.js','test-default-shell.js','test-powershell-tests.js','test-powershell-helper.js')
    & node.exe test/run-all-tests.js --no-build --out windows-test-results @tests
    if ($LASTEXITCODE -ne 0) { throw 'Windows regression checks failed.' }
    & node.exe test/test-tunnel-launch-preflight.mjs
    if ($LASTEXITCODE -ne 0) { throw 'Tunnel startup preflight regression failed.' }
    & node.exe deploy/windows/cross-platform-e2e.mjs windows-e2e-results.json
    if ($LASTEXITCODE -ne 0) { throw 'Windows end-to-end checks failed.' }
    if ($TunnelClient) {
        $client = (Resolve-Path -LiteralPath $TunnelClient).Path
        & node.exe deploy/windows/cross-platform-tunnel-test.mjs $client windows-tunnel-results.json
        if ($LASTEXITCODE -ne 0) { throw 'Windows loopback tunnel checks failed.' }
        & node.exe test/test-tunnel-health.mjs $client
        if ($LASTEXITCODE -ne 0) { throw 'Windows tunnel diagnostic checks failed.' }
    }
    if ($TestCredentialStore) {
        & (Join-Path $PSScriptRoot 'test-tunnel-credential-store.ps1')
    }
    Write-Host 'Windows native regression and end-to-end checks passed.'
} finally { Pop-Location }
