[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^tunnel_[A-Za-z0-9_-]{1,128}$')][string]$TunnelId,
    [string]$ProjectRoot = (Join-Path $PSScriptRoot '../..'),
    [string]$TunnelClient,
    [string]$NodePath,
    [switch]$ValidateOnly,
    [switch]$NonInteractive,
    [switch]$RunAsAdmin
)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath $ProjectRoot).Path
$node = if ($NodePath) { (Get-Command $NodePath -CommandType Application -ErrorAction Stop).Source } else { (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source }
$nodeVersion = & $node --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v(\d+\.\d+\.\d+)') { throw 'Unable to determine the Node.js version.' }
if ([version]$Matches[1] -lt [version]'22.12.0') { throw 'Node.js 22.12 or later is required.' }
$entry = Join-Path $project 'dist/index.js'
$preload = Join-Path $project 'dist/runtime/tunnel-worker-env.js'
if (!(Test-Path -LiteralPath $entry -PathType Leaf) -or !(Test-Path -LiteralPath $preload -PathType Leaf)) { throw 'Build the project first: npm.cmd ci; npm.cmd run build' }
# Use absolute paths, forward slashes (accepted by Win32), and the file URL
# form for Node --import. The official client parses the quoted argv directly.
function Quote-Argument([string]$value) {
    if ($value.Contains('"') -or $value.Contains("`n") -or $value.Contains("`r")) { throw 'Unsupported argument character.' }
    return '"' + $value.Replace('\','/') + '"'
}
$uri = ([System.Uri]::new($preload)).AbsoluteUri
$command = (Quote-Argument $node) + ' --import ' + (Quote-Argument $uri) + ' ' + (Quote-Argument $entry) + ' --offline-startup --managed-shutdown'
if ($RunAsAdmin) {
    $gsudoCommand = Get-Command gsudo.exe -CommandType Application -ErrorAction SilentlyContinue
    if (!$gsudoCommand) { $gsudoCommand = Get-Command gsudo -CommandType Application -ErrorAction SilentlyContinue }
    if (!$gsudoCommand) { throw '管理员模式需要 gsudo。请先运行：winget install gerardog.gsudo' }
    # Direct mode preserves the redirected stdio pipes used by the MCP worker.
    $command = (Quote-Argument $gsudoCommand.Source) + ' -d ' + $command
}
$profile = [ordered]@{
    config_version = 1
    control_plane = @{ base_url = 'https://api.openai.com'; tunnel_id = $TunnelId; api_key = 'env:CONTROL_PLANE_API_KEY' }
    health = @{ listen_addr = '127.0.0.1:0' }
    admin_ui = @{ open_browser = $false }
    log = @{ level = 'info'; format = 'json' }
    mcp = @{ commands = @(@{ channel = 'main'; command = $command }) }
}
& $node (Join-Path $project 'deploy/tunnel-launch-preflight.mjs')
if ($LASTEXITCODE -ne 0) { throw 'Tunnel startup preflight failed.' }
if ($ValidateOnly) {
    # Offline checks only. Never print a credential or start an internet tunnel.
    & $node --import $uri -e 'if(Object.keys(process.env).some(k=>/^CONTROL_PLANE_|^OPENAI_(API_KEY|ADMIN_KEY|ACCESS_TOKEN)$/i.test(k)))process.exit(1)'
    if ($LASTEXITCODE -ne 0) { throw 'Worker credential isolation check failed.' }
    Write-Host 'Worker startup configuration is ready (offline check).'
    return
}
if (!$TunnelClient) {
    $TunnelClient = Join-Path $PSScriptRoot 'tunnel-client/tunnel-client.exe'
}
$client = (Resolve-Path -LiteralPath $TunnelClient).Path
# Store only the non-secret profile under a unique temporary directory.
$temp = Join-Path ([IO.Path]::GetTempPath()) ('dc-tunnel-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($temp)
$profileFile = Join-Path $temp 'profile.yaml'
$secret = $null
$priorKey = [Environment]::GetEnvironmentVariable('CONTROL_PLANE_API_KEY', 'Process')
try {
    [IO.File]::WriteAllText($profileFile, ($profile | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
    . (Join-Path $PSScriptRoot 'tunnel-credential-store.ps1')
    $secret = Get-DesktopCommanderTunnelApiKey -TunnelId $TunnelId
    if ($null -ne $secret) {
        Write-Host 'Loaded API key from Windows Credential Manager.'
    } else {
        if ($NonInteractive) { throw 'No saved API key. Run the credential manager interactively first.' }
        Write-Host 'No saved API key was found for this tunnel.'
        $secret = Read-Host 'Enter your OpenAI tunnel runtime API key' -AsSecureString
        if ($null -eq $secret -or $secret.Length -eq 0) { throw 'API key required.' }
        $saveChoice = Read-Host 'Save this key in Windows Credential Manager for future starts? [Y/n]'
        if ($saveChoice -notmatch '^(?i:n|no)$') {
            Save-DesktopCommanderTunnelApiKey -TunnelId $TunnelId -ApiKey $secret
            Write-Host 'API key saved in Windows Credential Manager.'
        }
    }
    if ($null -eq $secret -or $secret.Length -eq 0) { throw 'API key required.' }
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try {
        if ($secret.Length -gt 1280) { throw 'API key exceeds the Windows Credential Manager size limit.' }
        [DesktopCommanderMcp.CredentialNative]::Validate($ptr, [uint32]($secret.Length * 2))
        $env:CONTROL_PLANE_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr)
    }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    & $client doctor --profile-file $profileFile --explain
    if ($LASTEXITCODE -ne 0) { throw "Tunnel doctor failed (exit $LASTEXITCODE)." }
    Write-Host 'Starting private MCP tunnel. Press Ctrl+C to stop.'
    & $client run --profile-file $profileFile
    if ($LASTEXITCODE -ne 0) { throw "Tunnel client exited with code $LASTEXITCODE." }
} finally {
    [Environment]::SetEnvironmentVariable('CONTROL_PLANE_API_KEY', $priorKey, 'Process')
    if ($secret) { $secret.Dispose() }
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}
