[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidatePattern('^tunnel_[A-Za-z0-9_-]{1,128}$')][string]$TunnelId,
    [Parameter(Mandatory = $true)][ValidateSet('Save', 'Update', 'Delete', 'Status')][string]$Action
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'tunnel-credential-store.ps1')

switch ($Action) {
    { $_ -in 'Save', 'Update' } {
        $secret = Read-Host 'Enter the new OpenAI tunnel runtime API key' -AsSecureString
        try {
            if ($null -eq $secret -or $secret.Length -eq 0) { throw 'API key required.' }
            Save-DesktopCommanderTunnelApiKey -TunnelId $TunnelId -ApiKey $secret
            Write-Host 'API key saved or updated in Windows Credential Manager.'
        } finally {
            if ($null -ne $secret) { $secret.Dispose() }
        }
    }
    'Delete' {
        if (Remove-DesktopCommanderTunnelApiKey -TunnelId $TunnelId) {
            Write-Host 'Saved API key deleted from Windows Credential Manager.'
        } else {
            Write-Host 'No saved API key exists for this tunnel.'
        }
    }
    'Status' {
        $secret = Get-DesktopCommanderTunnelApiKey -TunnelId $TunnelId
        if ($null -eq $secret) {
            Write-Host 'No API key is saved for this tunnel.'
        } else {
            $secret.Dispose()
            Write-Host 'An API key is saved in Windows Credential Manager.'
        }
    }
}
