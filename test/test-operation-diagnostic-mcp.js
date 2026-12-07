import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { connectToServer, closeClient, answerText } from './helpers/mcp-client.js';
import { createTestEnv } from './helpers/test-env.js';
import { runIfMain } from './helpers/run-if-main.js';

export default async function runTests() {
    const testEnv = createTestEnv();
    const file = path.join(testEnv.home, 'diagnostic-fixture.txt');
    let client;
    try {
        fs.writeFileSync(file, 'original');
        client = await connectToServer('operation-diagnostic-integration-test', testEnv.env);
        const call = (name, args) => client.callTool({ name, arguments: args });
        const diagnostic = result => result._meta?.['desktop-commander/operation-diagnostic'];
        const read = await call('read_file', { path: file });
        assert.notEqual(read.isError, true, answerText(read));
        assert.match(answerText(read), /original/);
        assert.equal(diagnostic(read), undefined);
        const denied = await call('write_file', { path: file, content: 'not authorized by explicit overwrite intent' });
        assert.equal(denied.isError, true, answerText(denied));
        assert.equal(diagnostic(denied)?.category, 'application_policy');
        assert.equal(fs.readFileSync(file, 'utf8'), 'original');
        const append = await call('write_file', { path: file, mode: 'append', content: ' appended' });
        assert.notEqual(append.isError, true, answerText(append));
        assert.match(fs.readFileSync(file, 'utf8'), /original[\s\S]*appended/);
        const malformed = await call('list_directory', { path: 42 });
        assert.equal(malformed.isError, true, answerText(malformed));
        assert.ok(diagnostic(malformed), 'handler/server failures should carry advisory diagnostics');
        const healthy = await call('read_file', { path: file });
        assert.notEqual(healthy.isError, true, answerText(healthy));
        assert.match(answerText(healthy), /appended/);
        console.log('PASS real MCP read, overwrite protection, explicit append, malformed input and post-error recovery');
        return true;
    } finally {
        await closeClient(client);
        testEnv.cleanup();
    }
}
runIfMain(import.meta.url, runTests);
