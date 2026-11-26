import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {resolveConnectorBrowser} from './helpers/connector-browser.mjs';
const local = path.resolve('test-browser-executable');
test('browser discovery awaits asynchronous Puppeteer executablePath', async () => {
    assert.equal(await resolveConnectorBrowser({env:{}, platform:'linux', exists:p=>p===local, bundled:async()=>local}), local);
});
test('explicit browser path has priority and invalid paths fail closed', async () => {
    assert.equal(await resolveConnectorBrowser({env:{DC_BROWSER_EXECUTABLE:local},exists:p=>p===local,bundled:()=>{throw Error('unexpected');}}),local);
    await assert.rejects(resolveConnectorBrowser({env:{DC_BROWSER_EXECUTABLE:'relative'},exists:()=>true}), /existing absolute/);
});
test('missing browsers produce actionable error',async()=>{
    await assert.rejects(resolveConnectorBrowser({env:{},platform:'linux',exists:()=>false,bundled:async()=>local}),/install Chrome\/Edge/);
});
