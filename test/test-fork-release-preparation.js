import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {validateRun,verifyArtifact} from '../scripts/prepare-fork-release.mjs';
const sha='a'.repeat(40), repo={full_name:'HuYang-s/desktopcommandermcp'};
const run={repository:repo,head_repository:repo,path:'.github/workflows/release-validation.yml',head_sha:sha,status:'completed',conclusion:'success'};
const jobs=['macos-latest','windows-latest'].flatMap(os=>['release','tests'].map(kind=>({name:kind+' ('+os+')',status:'completed',conclusion:'success'})));
test('fork release requires the exact successful workflow, commit and both platform jobs',()=>{
    validateRun(run,jobs,sha);
    assert.throws(()=>validateRun({...run,status:'in_progress'},jobs,sha),/not finished/);
    assert.throws(()=>validateRun({...run,conclusion:'failure'},jobs,sha),/did not succeed/);
    assert.throws(()=>validateRun({...run,path:'other.yml'},jobs,sha),/wrong workflow/);
    assert.throws(()=>validateRun(run,jobs,'b'.repeat(40)),/wrong commit/);
    assert.throws(()=>validateRun(run,jobs.slice(1),sha),/missing or ambiguous/);
    assert.throws(()=>validateRun(run,[...jobs,{...jobs[0]}],sha),/missing or ambiguous/);
    assert.throws(()=>validateRun(run,jobs.map((j,i)=>i?j:{...j,conclusion:'skipped'}),sha),/did not succeed/);
});
test('fork artifact verification rejects corruption, unexpected files, and missing checksum',()=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'dc-fork-verify-'));
    try {
        const base='desktop-commander-0.3.4.mcpb', bundle=path.join(dir,base);
        fs.writeFileSync(bundle,'fixture');
        const hash=createHash('sha256').update('fixture').digest('hex');
        assert.throws(()=>verifyArtifact(dir,'0.3.4'),/inventory/);
        fs.writeFileSync(bundle+'.sha256',hash+'  '+base+'\n');
        assert.equal(verifyArtifact(dir,'0.3.4').hash,hash);
        fs.writeFileSync(bundle,'tampered');
        assert.throws(()=>verifyArtifact(dir,'0.3.4'),/SHA256/);
        fs.writeFileSync(bundle,'fixture');
        fs.writeFileSync(path.join(dir,'extra'),'unexpected');
        assert.throws(()=>verifyArtifact(dir,'0.3.4'),/inventory/);
    } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
