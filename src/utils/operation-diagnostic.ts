/** Advisory only: never use this classification to authorize, retry, or replay a tool. */
export type FailureCategory = 'session' | 'application_policy' | 'os_permission' | 'missing_resource' | 'timeout' | 'input' | 'capacity' | 'unknown';

export interface OperationDiagnostic {
    category: FailureCategory;
    hint: string;
}

export function classifyOperationFailure(message: string): OperationDiagnostic {
    const value = message.trim();
    if (/^(?:McpServerError:\s*)?(?:Session terminated|MCP server is not initialized)\b/i.test(value)) {
        return { category: 'session', hint: 'Reconnect and initialize the MCP session; check the previous operation result before retrying.' };
    }
    if (/^(?:Path not allowed:|Write rejected to prevent accidental data loss:)/i.test(value)) {
        return { category: 'application_policy', hint: 'Review the requested operation and configured access scope in the local manager.' };
    }
    if (/^(?:Error:\s*)?(?:EACCES\b|EPERM\b|Permission denied\b|Access is denied\b|Cannot read file — permission denied\b)/i.test(value)) {
        return { category: 'os_permission', hint: 'Check local account permissions and use the operating system’s authorized workflow.' };
    }
    if (/^(?:Error:\s*)?(?:ENOENT\b|No such file or directory\b)/i.test(value)) {
        return { category: 'missing_resource', hint: 'Verify the target exists on the selected device and check the working directory.' };
    }
    if (/^(?:Error:\s*)?(?:ETIMEDOUT\b|Operation timed out\b|Cannot read file — operation timed out\b)/i.test(value)) {
        return { category: 'timeout', hint: 'Inspect the session or operation status before issuing another request.' };
    }
    if (/^Response exceeds the managed transport byte budget\./.test(value)) {
        return { category: 'capacity', hint: 'The read response is incomplete; request a smaller supported range. Do not interpret this as a permission denial.' };
    }
    if (/^No arguments provided for\b/i.test(value)) {
        return { category: 'input', hint: 'Validate tool arguments against the published schema.' };
    }
    return { category: 'unknown', hint: 'Inspect the original error and device logs; no cause is established.' };
}
