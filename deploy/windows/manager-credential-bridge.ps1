[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidatePattern('^tunnel_[A-Za-z0-9_-]{1,128}$')][string]$TunnelId,
    [Parameter(Mandatory = $true)][ValidateSet('Save', 'Status', 'Delete')][string]$Action
)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'tunnel-credential-store.ps1')

switch ($Action) {
    'Save' {
        $plain = [Console]::In.ReadLine()
        if ([string]::IsNullOrEmpty($plain)) { throw 'API key input is empty.' }
        try {
            $secret = ConvertTo-SecureString -String $plain -AsPlainText -Force
        }
        finally {
            $plain = $null
        }
        try {
            Save-DesktopCommanderTunnelApiKey -TunnelId $TunnelId -ApiKey $secret
            Write-Output 'API key saved in Windows Credential Manager.'
        }
        finally {
            if ($null -ne $secret) { $secret.Dispose() }
        }
    }
    'Status' {
        $secret = Get-DesktopCommanderTunnelApiKey -TunnelId $TunnelId
        if ($null -eq $secret) {
            Write-Output 'No API key is saved for this tunnel.'
        }
        else {
            $secret.Dispose()
            Write-Output 'An API key is saved for this tunnel.'
        }
    }
    'Delete' {
        if (Remove-DesktopCommanderTunnelApiKey -TunnelId $TunnelId) {
            Write-Output 'Saved API key deleted from Windows Credential Manager.'
        }
        else {
            Write-Output 'No API key is saved for this tunnel.'
        }
    }
}
