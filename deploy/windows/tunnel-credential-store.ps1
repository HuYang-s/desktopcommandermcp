$ErrorActionPreference = 'Stop'

if (-not ('DesktopCommanderMcp.CredentialNative' -as [type])) {
    Add-Type -Language CSharp -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security;

namespace DesktopCommanderMcp
{
    public static class CredentialNative
    {
        private const UInt32 CredentialTypeGeneric = 1;
        private const UInt32 CredentialPersistLocalMachine = 2;
        private const Int32 ErrorNotFound = 1168;
        private const UInt32 MaxCredentialBlobSize = 2560;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct NativeCredential
        {
            public UInt32 Flags;
            public UInt32 Type;
            [MarshalAs(UnmanagedType.LPWStr)] public String TargetName;
            [MarshalAs(UnmanagedType.LPWStr)] public String Comment;
            public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
            public UInt32 CredentialBlobSize;
            public IntPtr CredentialBlob;
            public UInt32 Persist;
            public UInt32 AttributeCount;
            public IntPtr Attributes;
            [MarshalAs(UnmanagedType.LPWStr)] public String TargetAlias;
            [MarshalAs(UnmanagedType.LPWStr)] public String UserName;
        }

        [DllImport("Advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern Boolean CredWrite(ref NativeCredential credential, UInt32 flags);

        [DllImport("Advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern Boolean CredRead(String target, UInt32 type, UInt32 flags, out IntPtr credential);

        [DllImport("Advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
        private static extern Boolean CredDelete(String target, UInt32 type, UInt32 flags);

        [DllImport("Advapi32.dll", EntryPoint = "CredFree")]
        private static extern void CredFree(IntPtr buffer);

        public static void Validate(IntPtr secret, UInt32 byteCount)
        {
            if (byteCount == 0 || byteCount > MaxCredentialBlobSize || (byteCount % 2) != 0)
                throw new ArgumentOutOfRangeException("byteCount", "Credential size is outside the Windows Credential Manager limit.");

            if (secret == IntPtr.Zero)
                throw new ArgumentNullException("secret");
            for (Int32 offset = 0; offset < byteCount; offset += 2)
            {
                Int32 character = Marshal.ReadInt16(secret, offset);
                if (character < 33 || character > 126)
                    throw new ArgumentException("API key must contain printable non-space ASCII characters.");
            }
        }

        public static void Write(String target, IntPtr secret, UInt32 byteCount)
        {
            Validate(secret, byteCount);
            NativeCredential credential = new NativeCredential();
            credential.Type = CredentialTypeGeneric;
            credential.TargetName = target;
            credential.Comment = "OpenAI Secure MCP Tunnel runtime API key";
            credential.CredentialBlobSize = byteCount;
            credential.CredentialBlob = secret;
            credential.Persist = CredentialPersistLocalMachine;
            credential.UserName = "OpenAI Tunnel Runtime API Key";

            if (!CredWrite(ref credential, 0))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows Credential Manager could not save the tunnel credential.");
        }

        public static SecureString ReadSecureString(String target)
        {
            IntPtr credentialPointer;
            if (!CredRead(target, CredentialTypeGeneric, 0, out credentialPointer))
            {
                Int32 error = Marshal.GetLastWin32Error();
                if (error == ErrorNotFound) return null;
                throw new Win32Exception(error, "Windows Credential Manager could not read the tunnel credential.");
            }

            try
            {
                NativeCredential credential = (NativeCredential)Marshal.PtrToStructure(
                    credentialPointer, typeof(NativeCredential));
                Validate(credential.CredentialBlob, credential.CredentialBlobSize);

                SecureString result = new SecureString();
                Int32 characterCount = checked((Int32)(credential.CredentialBlobSize / 2));
                for (Int32 index = 0; index < characterCount; index++)
                    result.AppendChar((Char)Marshal.ReadInt16(credential.CredentialBlob, index * 2));
                result.MakeReadOnly();
                return result;
            }
            finally
            {
                CredFree(credentialPointer);
            }
        }

        public static Boolean Delete(String target)
        {
            if (CredDelete(target, CredentialTypeGeneric, 0)) return true;
            Int32 error = Marshal.GetLastWin32Error();
            if (error == ErrorNotFound) return false;
            throw new Win32Exception(error, "Windows Credential Manager could not delete the tunnel credential.");
        }
    }
}
'@
}

function Get-DesktopCommanderTunnelCredentialTarget {
    param([Parameter(Mandatory = $true)][string]$TunnelId)

    if ($TunnelId -notmatch '^tunnel_[A-Za-z0-9_-]{1,128}$') {
        throw 'TunnelId has an invalid format.'
    }
    return "DesktopCommanderMCP:OpenAI:Tunnel:$TunnelId"
}

function Save-DesktopCommanderTunnelApiKey {
    param(
        [Parameter(Mandatory = $true)][string]$TunnelId,
        [Parameter(Mandatory = $true)][Security.SecureString]$ApiKey
    )

    if ($ApiKey.Length -eq 0) { throw 'API key cannot be empty.' }
    if ($ApiKey.Length -gt 1280) { throw 'API key exceeds the Windows Credential Manager size limit.' }
    $byteCount = [uint32]($ApiKey.Length * 2)

    $target = Get-DesktopCommanderTunnelCredentialTarget -TunnelId $TunnelId
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ApiKey)
    try {
        [DesktopCommanderMcp.CredentialNative]::Write($target, $pointer, $byteCount)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

function Get-DesktopCommanderTunnelApiKey {
    param([Parameter(Mandatory = $true)][string]$TunnelId)

    $target = Get-DesktopCommanderTunnelCredentialTarget -TunnelId $TunnelId
    return [DesktopCommanderMcp.CredentialNative]::ReadSecureString($target)
}

function Remove-DesktopCommanderTunnelApiKey {
    param([Parameter(Mandatory = $true)][string]$TunnelId)

    $target = Get-DesktopCommanderTunnelCredentialTarget -TunnelId $TunnelId
    return [DesktopCommanderMcp.CredentialNative]::Delete($target)
}
