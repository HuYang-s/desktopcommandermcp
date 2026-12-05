import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import releaseVersion from '../scripts/release-version.cjs';
import { validateReleaseVersion } from '../scripts/validate-release-version.cjs';

const { nextStableVersion } = releaseVersion;
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const json = (filename) => JSON.parse(readFileSync(filename, 'utf8'));

test('stable bumps promote prerelease patch versions, without skipping stable increments', () => {
    const cases = [
        ['0.3.2-alpha.3', 'patch', '0.3.2'],
        ['0.3.2-beta.1', 'patch', '0.3.2'],
        ['0.3.2-rc.4', 'patch', '0.3.2'],
        ['0.3.2-alpha.3', 'minor', '0.4.0'],
        ['0.3.2-alpha.3', 'major', '1.0.0'],
        ['0.3.1', 'patch', '0.3.2'],
        ['0.3.2', 'patch', '0.3.3'],
        ['0.3.2', 'minor', '0.4.0'],
        ['0.3.2', 'major', '1.0.0'],
    ];
    for (const [current, type, expected] of cases) {
        assert.equal(nextStableVersion(current, type), expected, `${current} + ${type}`);
    }
    assert.throws(() => nextStableVersion('0.3.2-alpha.3', 'unknown'), /Unknown release bump/);
    assert.throws(() => nextStableVersion('0.3.bad'), /Invalid release version/);
});

function writeManagerFixture(tmp, version = '0.3.1') {
    const manager = path.join(tmp, 'desktop-commander-manager');
    const tauri = path.join(manager, 'src-tauri');
    mkdirSync(tauri, { recursive: true });
    writeFileSync(path.join(manager, 'package.json'), JSON.stringify({ name: 'desktop-commander-manager', version }));
    writeFileSync(path.join(manager, 'package-lock.json'), JSON.stringify({
        name: 'desktop-commander-manager', version, lockfileVersion: 3,
        packages: { '': { name: 'desktop-commander-manager', version } },
    }));
    writeFileSync(path.join(tauri, 'tauri.conf.json'), JSON.stringify({ version }));
    writeFileSync(path.join(tauri, 'Cargo.toml'), `[package]\nname = "desktop-commander-manager"\nversion = "${version}"\n`);
    writeFileSync(path.join(tauri, 'Cargo.lock'), `[[package]]\nname = "desktop-commander-manager"\nversion = "${version}"\n`);
}

function fixture(current) {
    const tmp = mkdtempSync(path.join(tmpdir(), 'dc-release-promote-'));
    mkdirSync(path.join(tmp, 'src'));
    writeManagerFixture(tmp);
    copyFileSync(path.join(root, 'manifest.template.json'), path.join(tmp, 'manifest.template.json'));
    copyFileSync(path.join(root, 'manifest.json'), path.join(tmp, 'manifest.json'));
    writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
        name: '@wonderwhy-er/desktop-commander', version: current,
    }));
    writeFileSync(path.join(tmp, 'server.json'), JSON.stringify({
        name: 'io.github.wonderwhy-er/desktop-commander',
        version: '0.3.1',
        packages: [
            { registryType: 'npm', identifier: '@wonderwhy-er/desktop-commander', version: '0.3.1' },
            { registryType: 'npm', identifier: 'not-our-package', version: '5.0.0' },
        ],
    }));
    writeFileSync(path.join(tmp, 'package-lock.json'), JSON.stringify({
        name: '@wonderwhy-er/desktop-commander',
        version: '0.3.1',
        lockfileVersion: 3,
        packages: {
            '': { name: '@wonderwhy-er/desktop-commander', version: '0.3.1' },
            'node_modules/example': { version: '7.8.9' },
        },
    }));
    return tmp;
}

function sync(tmp, ...args) {
    execFileSync(process.execPath, [path.join(root, 'scripts/sync-version.js'), ...args], {
        cwd: tmp, stdio: 'pipe',
    });
}

test('alpha patch promotion synchronizes npm, server, lockfile, TS and MCPB manifest', () => {
    const tmp = fixture('0.3.2-alpha.3');
    try {
        sync(tmp, '--bump');
        const pkg = json(path.join(tmp, 'package.json'));
        const srv = json(path.join(tmp, 'server.json'));
        const lock = json(path.join(tmp, 'package-lock.json'));
        const manifest = json(path.join(tmp, 'manifest.json'));
        assert.equal(pkg.version, '0.3.2');
        assert.equal(srv.version, '0.3.2');
        assert.equal(srv.packages[0].version, '0.3.2');
        assert.equal(srv.packages[1].version, '5.0.0');
        assert.equal(lock.version, '0.3.2');
        assert.equal(lock.packages[''].version, '0.3.2');
        assert.equal(lock.packages['node_modules/example'].version, '7.8.9');
        assert.equal(readFileSync(path.join(tmp, 'src/version.ts'), 'utf8'),
            "export const VERSION = '0.3.2';\n");
        const expectedManifest = json(path.join(tmp, 'manifest.template.json'));
        expectedManifest.version = '0.3.2';
        delete expectedManifest.$schema;
        assert.deepEqual(manifest, expectedManifest);
        assert.equal(json(path.join(tmp, 'desktop-commander-manager/package.json')).version, '0.3.2');
        assert.equal(json(path.join(tmp, 'desktop-commander-manager/package-lock.json')).version, '0.3.2');
        assert.equal(json(path.join(tmp, 'desktop-commander-manager/src-tauri/tauri.conf.json')).version, '0.3.2');
        assert.match(readFileSync(path.join(tmp, 'desktop-commander-manager/src-tauri/Cargo.toml'), 'utf8'), /version = "0.3.2"/);
        assert.match(readFileSync(path.join(tmp, 'desktop-commander-manager/src-tauri/Cargo.lock'), 'utf8'), /version = "0.3.2"/);
        assert.equal(validateReleaseVersion(tmp, '0.3.2').version, '0.3.2');
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('synchronizing alpha without a stable bump leaves root stable manifest unchanged', () => {
    const tmp = fixture('0.3.2-alpha.3');
    try {
        const before = readFileSync(path.join(tmp, 'manifest.json'), 'utf8');
        sync(tmp);
        assert.equal(json(path.join(tmp, 'package.json')).version, '0.3.2-alpha.3');
        assert.equal(json(path.join(tmp, 'package-lock.json')).version, '0.3.2-alpha.3');
        assert.equal(json(path.join(tmp, 'server.json')).version, '0.3.2-alpha.3');
        assert.equal(readFileSync(path.join(tmp, 'manifest.json'), 'utf8'), before);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('GitHub workflow skip flag is opt-in and build/release checks remain mandatory', () => {
    const workflow = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8').replaceAll('\r\n', '\n');
    assert.match(workflow, /skip_tests:\s*\n\s+description:.*\n\s+required: false\s*\n\s+type: boolean\s*\n\s+default: false/);
    assert.match(workflow, /name: Run tests \(cut mode\)\s*\n\s+if: steps\.mode\.outputs\.mode == 'cut' && !inputs\.skip_tests/);
    assert.match(workflow, /name: Note skipped release tests\s*\n\s+if: steps\.mode\.outputs\.mode == 'cut' && inputs\.skip_tests/);
    assert.ok(workflow.includes('name: Install dependencies'));
    assert.ok(workflow.includes('GITHUB_TOKEN: ${{ github.token }} # authenticate the ripgrep postinstall download only'));
    assert.ok(workflow.includes('run: npm ci'));
    assert.ok(workflow.includes('name: Build MCPB bundle'));
    assert.ok(workflow.includes('run: npm run build:mcpb'));
    assert.match(workflow, /name: Verify MCPB bundle/);
    assert.match(workflow, /git add package\.json package-lock\.json server\.json src\/version\.ts manifest\.json/);
    assert.doesNotMatch(workflow, /Current version .* is a pre-release; set a stable version first/);
});

test('release metadata validator accepts Windows CRLF without accepting version drift', () => {
    const tmp = fixture('0.3.2-alpha.3');
    try {
        sync(tmp, '--bump');
        const source = path.join(tmp, 'src/version.ts');
        writeFileSync(source, "export const VERSION = '0.3.2';\r\n");
        assert.equal(validateReleaseVersion(tmp, '0.3.2').version, '0.3.2');
        writeFileSync(source, "export const VERSION = '9.9.9';\r\n");
        assert.throws(() => validateReleaseVersion(tmp), /src\/version.ts version mismatch/);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('release metadata validator detects lockfile version drift', () => {
    const tmp = fixture('0.3.2-alpha.3');
    try {
        sync(tmp, '--bump');
        assert.equal(validateReleaseVersion(tmp, '0.3.2').version, '0.3.2');
        const lockPath = path.join(tmp, 'package-lock.json');
        const lock = json(lockPath);
        lock.packages[''].version = '9.9.9';
        writeFileSync(lockPath, JSON.stringify(lock));
        assert.throws(() => validateReleaseVersion(tmp), /package-lock.json root package version mismatch/);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('release workflow is upstream-only, serialized, least-privilege and verifies checksums', () => {
    const workflow = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8').replaceAll('\r\n', '\n');
    assert.ok(workflow.includes('wonderwhy-er/desktopcommandermcp'));
    assert.ok(workflow.includes('group: desktop-commander-release'));
    assert.ok(workflow.includes('id-token: write # npm trusted publishing OIDC'));
    assert.ok(workflow.includes('id-token: write # MCP Registry OIDC'));
    assert.ok(workflow.includes('scripts/validate-release-version.cjs'));
    assert.ok(workflow.includes('sha256sum --check'));
    assert.ok(workflow.includes('gh release upload'));
    assert.ok(workflow.includes('node scripts/audit-release-bundle.cjs'));
    assert.ok(workflow.includes('git merge-base --is-ancestor HEAD origin/main'));
    assert.ok(workflow.includes('persist-credentials: false'));
    assert.ok(workflow.includes('gh auth setup-git'));
    assert.ok(!workflow.includes('  GITHUB_TOKEN: ${{ github.token }}\n  # Chrome is never launched'));

});

test('release CLI refuses a fork remote before attempting any release action', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'dc-release-fork-'));
    try {
        execFileSync('git', ['init', '-q'], { cwd: tmp });
        execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/HuYang-s/desktopcommandermcp.git'], { cwd: tmp });
        const result = spawnSync(process.execPath, [path.join(root, 'scripts/publish-release.cjs'), '--skip-tests', '--dry-run'], {
            cwd: tmp, encoding: 'utf8',
        });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Refusing official release/);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('release audit fails closed when the MCPB bundle has not been built', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'dc-release-audit-'));
    try {
        const result = spawnSync(process.execPath, [path.join(root, 'scripts/audit-release-bundle.cjs')], {
            cwd: tmp, encoding: 'utf8',
        });
        assert.equal(result.status, 2);
        assert.match(result.stderr, /MCPB production bundle not found/);
    } finally {
        rmSync(tmp, { recursive: true, force: true });
    }
});

test('release rehearsal no longer force-moves an existing tag', () => {
    const script = readFileSync(path.join(root, 'scripts/publish-release.cjs'), 'utf8');
    assert.match(script, /Refusing to move a published tag/);
    assert.doesNotMatch(script, /git tag -f|git push -f origin/);
});

test('local CLI refuses a fork-tracking branch and a noncanonical push URL', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'dc-release-remote-'));
    try {
        execFileSync('git', ['init','-q','-b','main'], {cwd:tmp});
        execFileSync('git', ['remote','add','origin','https://github.com/wonderwhy-er/DesktopCommanderMCP.git'], {cwd:tmp});
        execFileSync('git', ['remote','add','github','https://github.com/HuYang-s/desktopcommandermcp.git'], {cwd:tmp});
        execFileSync('git', ['config','branch.main.remote','github'], {cwd:tmp});
        const invoke = () => spawnSync(process.execPath,[path.join(root,'scripts/publish-release.cjs'),'--skip-tests','--dry-run'],{cwd:tmp,encoding:'utf8'});
        assert.match(invoke().stderr,/Refusing official release/);
        execFileSync('git',['config','branch.main.remote','origin'],{cwd:tmp});
        execFileSync('git',['remote','set-url','--push','origin','https://github.com/HuYang-s/desktopcommandermcp.git'],{cwd:tmp});
        assert.match(invoke().stderr,/Refusing official release/);
    } finally {rmSync(tmp,{recursive:true,force:true});}
});
test('local CLI --skip-tests dispatches CI rather than running local tests', () => {
    const tmp = mkdtempSync(path.join(tmpdir(),'dc-release-upstream-'));
    try {
        execFileSync('git',['init','-q','-b','main'],{cwd:tmp});
        execFileSync('git',['remote','add','origin','https://github.com/wonderwhy-er/DesktopCommanderMCP.git'],{cwd:tmp});
        const result = execFileSync(process.execPath, [
            path.join(root, 'scripts/publish-release.cjs'), '--skip-tests', '--dry-run',
        ], { cwd: tmp, encoding: 'utf8' });
        assert.ok(result.includes('gh workflow run release.yml --repo wonderwhy-er/DesktopCommanderMCP --ref main -f bump=patch -f skip_tests=true'));
        assert.match(result, /DRY RUN - not dispatching/);
    } finally {rmSync(tmp,{recursive:true,force:true});}
});
