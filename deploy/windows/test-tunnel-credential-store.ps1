[CmdletBinding()]
param(
    [string]$ReadOnlyTunnelId,
    [string]$ExpectedFixtureHash
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'tunnel-credential-store.ps1')

function ConvertTo-TestPlainText {
    param([Security.SecureString]$Value)
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

function Get-TestFixtureHash {
    param([string]$Value)
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        return [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Value))).Replace('-', '')
    } finally {
        $hash.Dispose()
    }
}

# The child runs with a separate PowerShell process and reads only the
# randomly generated test credential. No secret value is passed on argv.
if ($ReadOnlyTunnelId) {
    if ($ReadOnlyTunnelId -notmatch '^tunnel_credential_test_[a-f0-9]{32}$' -or
        $ExpectedFixtureHash -notmatch '^[A-F0-9]{64}$') {
        throw 'Child verification requires a temporary fixture account and SHA-256.'
    }
    $childSecret = Get-DesktopCommanderTunnelApiKey -TunnelId $ReadOnlyTunnelId
    try {
        if ($null -eq $childSecret -or
            (Get-TestFixtureHash (ConvertTo-TestPlainText $childSecret)) -cne $ExpectedFixtureHash) {
            throw 'Cross-process credential read failed.'
        }
        Write-Host 'PASS independent PowerShell process read the persisted fixture.'
    } finally {
        if ($null -ne $childSecret) { $childSecret.Dispose() }
    }
    return
}

$testTunnelId = 'tunnel_credential_test_' + [Guid]::NewGuid().ToString('N')
$otherTunnelId = $testTunnelId + '_other'
$firstFixture = 'fixture-' + [Guid]::NewGuid().ToString('N')
$secondFixture = 'fixture-' + [Guid]::NewGuid().ToString('N')
$firstSecret = ConvertTo-SecureString -String $firstFixture -AsPlainText -Force
$secondSecret = ConvertTo-SecureString -String $secondFixture -AsPlainText -Force
$readSecret = $null
$updatedSecret = $null

try {
    Save-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId -ApiKey $firstSecret
    $readSecret = Get-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId
    if ($null -eq $readSecret -or (ConvertTo-TestPlainText $readSecret) -cne $firstFixture) {
        throw 'Credential Manager save/read verification failed.'
    }
    $readSecret.Dispose()
    $readSecret = $null

    Save-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId -ApiKey $secondSecret
    $updatedSecret = Get-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId
    if ($null -eq $updatedSecret -or (ConvertTo-TestPlainText $updatedSecret) -cne $secondFixture) {
        throw 'Credential Manager update verification failed.'
    }
    $updatedSecret.Dispose()
    $updatedSecret = $null

    $hostExe = (Get-Process -Id $PID).Path
    $fixtureHash = Get-TestFixtureHash $secondFixture
    & $hostExe -NoLogo -NoProfile -NonInteractive -File $PSCommandPath -ReadOnlyTunnelId $testTunnelId -ExpectedFixtureHash $fixtureHash
    if ($LASTEXITCODE -ne 0) { throw "Independent PowerShell verification failed (exit $LASTEXITCODE)." }

    Save-DesktopCommanderTunnelApiKey -TunnelId $otherTunnelId -ApiKey $firstSecret
    $otherSecret = Get-DesktopCommanderTunnelApiKey -TunnelId $otherTunnelId
    try {
        if ($null -eq $otherSecret -or (ConvertTo-TestPlainText $otherSecret) -cne $firstFixture) {
            throw 'Separate tunnel credential read failed.'
        }
    } finally {
        if ($null -ne $otherSecret) { $otherSecret.Dispose() }
    }

    foreach ($invalid in @('contains whitespace', ('x' * 1281), ("has" + [char]9 + "tab"), ([string][char]0x4E2D))) {
        $invalidSecret = ConvertTo-SecureString -String $invalid -AsPlainText -Force
        try {
            $rejected = $false
            try { Save-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId -ApiKey $invalidSecret }
            catch { $rejected = $true }
            if (-not $rejected) { throw 'Invalid credential was accepted.' }
        } finally {
            $invalidSecret.Dispose()
        }
    }

    $updatedSecret = Get-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId
    if ($null -eq $updatedSecret -or (ConvertTo-TestPlainText $updatedSecret) -cne $secondFixture) {
        throw 'Invalid save changed the previous credential.'
    }
    $updatedSecret.Dispose()
    $updatedSecret = $null

    if (-not (Remove-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId)) {
        throw 'Credential Manager delete verification failed.'
    }
    if ($null -ne (Get-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId)) {
        throw 'Credential Manager returned a credential after deletion.'
    }
    if (-not (Remove-DesktopCommanderTunnelApiKey -TunnelId $otherTunnelId)) {
        throw 'Separate tunnel credential was lost or could not be deleted.'
    }
    if (Remove-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId) {
        throw 'Deleting a missing credential unexpectedly succeeded.'
    }
    Write-Host 'PASS Windows Credential Manager CRUD, missing-entry, isolation and invalid-input checks.'
} finally {
    if ($null -ne $readSecret) { $readSecret.Dispose() }
    if ($null -ne $updatedSecret) { $updatedSecret.Dispose() }
    $firstSecret.Dispose()
    $secondSecret.Dispose()
    [void](Remove-DesktopCommanderTunnelApiKey -TunnelId $testTunnelId)
    [void](Remove-DesktopCommanderTunnelApiKey -TunnelId $otherTunnelId)
}
