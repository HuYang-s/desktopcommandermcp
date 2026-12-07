import assert from 'node:assert/strict';
import { runIfMain } from './helpers/run-if-main.js';
import { classifyOperationFailure } from '../dist/utils/operation-diagnostic.js';
export default async function runTests() {
    const cases = [
        ['McpServerError: Session terminated', 'session'],
        ['MCP server is not initialized; send initialize', 'session'],
        ['Path not allowed: /example. Must be within one of these directories: /work', 'application_policy'],
        ['Write rejected to prevent accidental data loss: /example', 'application_policy'],
        ['EACCES: permission denied', 'os_permission'],
        ['EPERM: operation not permitted', 'os_permission'],
        ['Access is denied', 'os_permission'],
        ['Cannot read file — permission denied (EACCES).', 'os_permission'],
        ['ENOENT: no such file or directory', 'missing_resource'],
        ['ETIMEDOUT: timed out', 'timeout'],
        ['Cannot read file — operation timed out (ETIMEDOUT).', 'timeout'],
        ['No arguments provided for read_file command', 'input'],
        ['Command output says Session terminated', 'unknown'],
        ['Configuration not available', 'unknown'],
        ['', 'unknown'],
        ['ReferenceError: NODE_OK is not defined', 'unknown'],
        ['zsh:1: command not found: node', 'unknown'],
        ['403 Forbidden', 'unknown'],
        ['Response exceeds the managed transport byte budget. No complete result was returned.', 'capacity'],
        ['Program output: Response exceeds the managed transport byte budget.', 'unknown'],
        ['A successful program printed Permission denied', 'unknown'],
    ];
    for (const [message, category] of cases) {
        const result = classifyOperationFailure(message);
        assert.equal(result.category, category, message);
        assert.ok(result.hint.length > 0);
        assert.ok(!result.hint.includes('/example'));
        assert.deepEqual(Object.keys(result).sort(), ['category', 'hint']);
    }
    console.log(`PASS ${cases.length} diagnostic classifications`);
    return true;
}
runIfMain(import.meta.url, runTests);
