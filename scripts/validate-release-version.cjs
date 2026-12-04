'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const PACKAGE_NAME = '@wonderwhy-er/desktop-commander';
const SERVER_NAME = 'io.github.wonderwhy-er/desktop-commander';
const STABLE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function readJson(root, relativePath) {
    return JSON.parse(fs.readFileSync(path.join(root, relativePath), 'utf8'));
}

function validateReleaseVersion(root = process.cwd(), expectedVersion) {
    const packageJson = readJson(root, 'package.json');
    const version = packageJson.version;

    assert.equal(packageJson.name, PACKAGE_NAME, 'package.json name mismatch');
    assert.equal(typeof version, 'string', 'package.json version must be a string');
    assert.match(version, STABLE_VERSION, 'stable release version must be X.Y.Z');
    if (expectedVersion !== undefined) {
        assert.equal(version, expectedVersion, 'package.json version does not match the release tag');
    }

    const lock = readJson(root, 'package-lock.json');
    assert.equal(lock.name, PACKAGE_NAME, 'package-lock.json package name mismatch');
    assert.equal(lock.version, version, 'package-lock.json top-level version mismatch');
    assert.equal(lock.packages && lock.packages[''] && lock.packages[''].name, PACKAGE_NAME,
        'package-lock.json root package name mismatch');
    assert.equal(lock.packages && lock.packages[''] && lock.packages[''].version, version,
        'package-lock.json root package version mismatch');

    const server = readJson(root, 'server.json');
    assert.equal(server.name, SERVER_NAME, 'server.json name mismatch');
    assert.equal(server.version, version, 'server.json version mismatch');
    const npmPackages = (server.packages || []).filter(entry =>
        entry.registryType === 'npm' && entry.identifier === PACKAGE_NAME);
    assert.equal(npmPackages.length, 1, 'server.json must contain exactly one npm package entry');
    assert.equal(npmPackages[0].version, version, 'server.json npm package version mismatch');

    const sourceVersion = fs.readFileSync(path.join(root, 'src/version.ts'), 'utf8').replace(/\r\n/g, '\n');
    assert.equal(sourceVersion, "export const VERSION = '" + version + "';\n",
        'src/version.ts version mismatch');

    const template = readJson(root, 'manifest.template.json');
    template.version = version;
    delete template.$schema;
    assert.deepEqual(readJson(root, 'manifest.json'), template,
        'root manifest.json does not match manifest.template.json for this release');

    const managerPackage = readJson(root, 'desktop-commander-manager/package.json');
    assert.equal(managerPackage.version, version, 'Manager package.json version mismatch');
    const managerLock = readJson(root, 'desktop-commander-manager/package-lock.json');
    assert.equal(managerLock.version, version, 'Manager package-lock.json top-level version mismatch');
    assert.equal(managerLock.packages?.['']?.version, version, 'Manager package-lock.json root version mismatch');
    const tauriConfig = readJson(root, 'desktop-commander-manager/src-tauri/tauri.conf.json');
    assert.equal(tauriConfig.version, version, 'Manager Tauri version mismatch');
    const cargoToml = fs.readFileSync(path.join(root, 'desktop-commander-manager/src-tauri/Cargo.toml'), 'utf8');
    const cargoVersion = cargoToml.match(/\[package\][\s\S]*?^version = \"([^\"]+)\"/m)?.[1];
    assert.equal(cargoVersion, version, 'Manager Cargo.toml version mismatch');
    const cargoLock = fs.readFileSync(path.join(root, 'desktop-commander-manager/src-tauri/Cargo.lock'), 'utf8');
    const lockedManagerVersion = cargoLock.match(/\[\[package\]\]\r?\nname = \"desktop-commander-manager\"\r?\nversion = \"([^\"]+)\"/m)?.[1];
    assert.equal(lockedManagerVersion, version, 'Manager Cargo.lock version mismatch');

    return { version, packageName: PACKAGE_NAME, serverName: SERVER_NAME, managerVersion: version };
}

if (require.main === module) {
    try {
        const result = validateReleaseVersion(process.cwd(), process.argv[2]);
        console.log('Release metadata is consistent: ' + result.version);
    } catch (error) {
        console.error('Release metadata validation failed: ' + error.message);
        process.exitCode = 1;
    }
}

module.exports = { validateReleaseVersion, PACKAGE_NAME, SERVER_NAME };
