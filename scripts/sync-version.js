import { existsSync, readFileSync, writeFileSync } from 'fs';
import releaseVersion from './release-version.cjs';

const { nextStableVersion } = releaseVersion;

// Read command line arguments
const shouldBump = process.argv.includes('--bump');
const bumpType = process.argv.includes('--major') ? 'major' 
               : process.argv.includes('--minor') ? 'minor' 
               : 'patch';

// Read version from package.json
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let version = pkg.version;

// Bump version if requested
if (shouldBump) {
    version = nextStableVersion(version, bumpType);
    // Update package.json
    pkg.version = version;
    writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
}

// Update server.json
const serverJson = JSON.parse(readFileSync('server.json', 'utf8'));
serverJson.version = version;
// Also update the package version in the packages array
if (serverJson.packages && serverJson.packages.length > 0) {
    serverJson.packages.forEach(pkg => {
        if (pkg.registryType === 'npm' && pkg.identifier === '@wonderwhy-er/desktop-commander') {
            pkg.version = version;
        }
    });
}
writeFileSync('server.json', JSON.stringify(serverJson, null, 2) + '\n');

// Update version.ts
const versionFileContent = `export const VERSION = '${version}';\n`;
writeFileSync('src/version.ts', versionFileContent);

// npm ci uses this lockfile on the next checkout, and release tags should
// describe a single version across every tracked package metadata file.
if (existsSync('package-lock.json')) {
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
    lock.version = version;
    if (lock.packages?.['']) lock.packages[''].version = version;
    writeFileSync('package-lock.json', JSON.stringify(lock, null, 2) + '\n');
}

// The repository-root manifest is a discoverable snapshot of the latest STABLE MCPB.
// Never advertise an alpha/beta package to directory crawlers. The real bundle
// manifest is generated from the same template in scripts/build-mcpb.cjs.
const stableRelease = /^\d+\.\d+\.\d+$/.test(version);
if (stableRelease) {
    const template = readFileSync('manifest.template.json', 'utf8');
    const manifest = JSON.parse(template.replace('"{{VERSION}}"', JSON.stringify(version)));
    // This schema path is meaningful only inside the bundle build directory.
    delete manifest.$schema;
    writeFileSync('manifest.json', JSON.stringify(manifest, null, 2) + '\n');
}

// Keep the native Manager on the same product release as the Worker.
// Its build metadata is separate, but the user-facing product version must not drift.
const managerRoot = 'desktop-commander-manager';
const managerPackagePath = `${managerRoot}/package.json`;
const managerPackage = JSON.parse(readFileSync(managerPackagePath, 'utf8'));
managerPackage.version = version;
writeFileSync(managerPackagePath, JSON.stringify(managerPackage, null, 2) + '\n');

const managerLockPath = `${managerRoot}/package-lock.json`;
if (existsSync(managerLockPath)) {
    const managerLock = JSON.parse(readFileSync(managerLockPath, 'utf8'));
    managerLock.version = version;
    if (managerLock.packages?.['']) managerLock.packages[''].version = version;
    writeFileSync(managerLockPath, JSON.stringify(managerLock, null, 2) + '\n');
}

const tauriConfigPath = `${managerRoot}/src-tauri/tauri.conf.json`;
const tauriConfig = JSON.parse(readFileSync(tauriConfigPath, 'utf8'));
tauriConfig.version = version;
writeFileSync(tauriConfigPath, JSON.stringify(tauriConfig, null, 2) + '\n');

const cargoTomlPath = `${managerRoot}/src-tauri/Cargo.toml`;
const cargoToml = readFileSync(cargoTomlPath, 'utf8');
const updatedCargoToml = cargoToml.replace(/(\[package\][\s\S]*?\r?\nversion = ")[^\"]+(\")/, `$1${version}$2`);
if (updatedCargoToml === cargoToml) throw new Error('Could not locate Manager Cargo.toml package version');
writeFileSync(cargoTomlPath, updatedCargoToml);

const cargoLockPath = `${managerRoot}/src-tauri/Cargo.lock`;
if (existsSync(cargoLockPath)) {
    const cargoLock = readFileSync(cargoLockPath, 'utf8');
    const updatedCargoLock = cargoLock.replace(/(\[\[package\]\]\r?\nname = \"desktop-commander-manager\"\r?\nversion = ")[^\"]+(\")/, `$1${version}$2`);
    if (updatedCargoLock === cargoLock) throw new Error('Could not locate Manager package in Cargo.lock');
    writeFileSync(cargoLockPath, updatedCargoLock);
}

console.log(`Version ${version} synchronized across Worker and Manager manifests${stableRelease ? ', and stable manifest.json' : ' (stable root manifest unchanged)'}`);
