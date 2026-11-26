import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const repository = 'HuYang-s/desktopcommandermcp';
const platforms = ['macos-latest', 'windows-latest'];

export function validateRun(run, jobs, expectedCommit) {
    assert.match(expectedCommit, /^[a-f0-9]{40}$/);
    assert.equal(run.repository?.full_name?.toLowerCase(), repository.toLowerCase(), 'wrong repository');
    assert.equal(run.head_repository?.full_name?.toLowerCase(), repository.toLowerCase(), 'wrong source repository');
    assert.equal(run.path, '.github/workflows/release-validation.yml', 'wrong workflow');
    assert.equal(run.head_sha, expectedCommit, 'wrong commit');
    assert.equal(run.status, 'completed', 'validation is not finished');
    assert.equal(run.conclusion, 'success', 'validation did not succeed');
    for (const os of platforms) {
        for (const kind of ['release', 'tests']) {
            const matching = jobs.filter(job => job.name === kind + ' (' + os + ')');
            assert.equal(matching.length, 1, 'missing or ambiguous required job: ' + kind + ' ' + os);
            assert.equal(matching[0].status, 'completed');
            assert.equal(matching[0].conclusion, 'success', 'required job did not succeed: ' + matching[0].name);
        }
    }
}
export function verifyArtifact(directory, version) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    const basename = 'desktop-commander-' + version + '.mcpb';
    const expected = [basename, basename + '.sha256'].sort();
    assert.deepEqual(fs.readdirSync(directory).sort(), expected, 'unexpected artifact file inventory');
    const bundle = path.join(directory, basename);
    const checksum = path.join(directory, basename + '.sha256');
    for (const filename of [bundle, checksum]) {
        assert.ok(fs.lstatSync(filename).isFile(), 'artifact must be a regular file');
    }
    const content = fs.readFileSync(checksum, 'utf8').trim();
    const hash = createHash('sha256').update(fs.readFileSync(bundle)).digest('hex');
    assert.equal(content, hash + '  ' + basename, 'artifact SHA256 mismatch');
    return {basename, hash, bytes:fs.statSync(bundle).size};
}

function gh(args) {
    return execFileSync('gh', args, {encoding:'utf8', timeout:180_000, maxBuffer:4*1024*1024});
}
function main() {
    const {values} = parseArgs({options:{'run-id':{type:'string'}, out:{type:'string'}, commit:{type:'string'}, help:{type:'boolean'}}});
    if(values.help) {
        console.log('node scripts/prepare-fork-release.mjs --run-id ID --commit FULL_SHA --out NEW_DIRECTORY');
        console.log('Downloads verified macOS/Windows assets from a successful fork validation. Does not publish.');
        return;
    }
    assert.match(values['run-id'] || '', /^[1-9][0-9]*$/, 'provide a numeric --run-id');
    assert.ok(values.out && values.commit, 'provide --out and --commit');
    assert.match(values.commit, /^[a-f0-9]{40}$/);
    const id = values['run-id'];
    const endpoint = 'repos/' + repository + '/actions/runs/' + id;
    const run = JSON.parse(gh(['api', endpoint]));
    const jobs = JSON.parse(gh(['api', endpoint + '/attempts/' + run.run_attempt + '/jobs?per_page=100'])).jobs;
    validateRun(run, jobs, values.commit);
    const root = fileURLToPath(new URL('../', import.meta.url));
    const packageText = execFileSync('git', ['show', values.commit + ':package.json'], {cwd:root,encoding:'utf8'});
    const version = JSON.parse(packageText).version;
    assert.match(version,/^\d+\.\d+\.\d+$/);
    const output = path.resolve(values.out);
    fs.mkdirSync(output, {recursive:false});
    try {
        const assets = [];
        for (const os of platforms) {
            const artifactName = 'release-validation-' + os;
            const folder = path.join(output, artifactName);
            gh(['run','download',id,'--repo',repository,'--name',artifactName,'--dir',folder]);
            const result = verifyArtifact(folder, version);
            const suffix = os === 'macos-latest' ? 'macos' : 'windows';
            const name = 'desktop-commander-' + version + '-fork-' + suffix + '.mcpb';
            fs.renameSync(path.join(folder,result.basename),path.join(output,name));
            fs.writeFileSync(path.join(output,name+'.sha256'),result.hash+'  '+name+'\n');
            fs.rmSync(folder,{recursive:true,force:true});
            assets.push({platform:suffix,filename:name,sha256:result.hash,bytes:result.bytes});
        }
        const tag = 'fork-v' + version + '-' + values.commit.slice(0,12);
        const manifest = {repository, version, tag, commit:values.commit, validationRun:run.html_url, assets};
        fs.writeFileSync(path.join(output,'release-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
        fs.writeFileSync(path.join(output,'RELEASE-NOTES.md'), '# '+tag+'\n\nFork build, not an official upstream npm or MCP Registry release.\n\nValidated source: '+values.commit+'\n\nValidation: '+run.html_url+'\n\nInstall the MCPB for your own OS; verify its SHA-256 file first.\n\n'+assets.map(a=>'- '+a.filename+' ('+a.bytes+' bytes)').join('\n')+'\n');
        console.log(JSON.stringify(manifest,null,2));
    } catch(error) {
        fs.rmSync(output,{recursive:true,force:true});
        throw error;
    }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    try {main();} catch(error) {console.error(error.message);process.exitCode=1;}
}
