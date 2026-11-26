import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-npm-package-'));
const npmCli = process.env.npm_execpath;
assert.ok(npmCli, 'Run using npm run verify:npm-package');
const env = { ...process.env, DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1', PUPPETEER_SKIP_DOWNLOAD: '1', npm_config_ignore_scripts: 'true', npm_config_fund: 'false' };
const npm = (args, cwd) => execFileSync(process.execPath, [npmCli, ...args], {cwd, env, encoding:'utf8', stdio:['ignore','pipe','inherit'], timeout: 300_000});
try {
  npm(['pack', '--ignore-scripts', '--pack-destination', work], root);
  const archives = fs.readdirSync(work).filter(f => f.endsWith('.tgz'));
  assert.equal(archives.length, 1);
  const install = path.join(work, 'install');
  fs.mkdirSync(install);
  fs.writeFileSync(path.join(install, 'package.json'), JSON.stringify({name:'dc-consumer-check', version:'1.0.0', private:true}));
  npm(['install', '--ignore-scripts', '--no-audit', path.join(work, archives[0])], install);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const installed = path.join(install, 'node_modules', pkg.name);
  const requireFromPackage = createRequire(path.join(installed, 'package.json'));
  const Excel = requireFromPackage('exceljs');
  const requireFromExcel = createRequire(requireFromPackage.resolve('exceljs'));
  assert.equal(requireFromExcel('uuid/package.json').version, lock.packages['node_modules/uuid'].version, 'consumer must resolve the audited UUID');
  const workbook = new Excel.Workbook();
  workbook.addWorksheet('Sheet').addRow(['release', 42]);
  const other = new Excel.Workbook();
  await other.xlsx.load(await workbook.xlsx.writeBuffer());
  assert.equal(other.getWorksheet('Sheet').getCell('B1').value, 42);
  await import(pathToFileURL(path.join(installed, 'dist/remote-device/transport-telemetry.js')).href);
  const audit = JSON.parse(npm(['audit', '--omit=dev', '--audit-level=low', '--json'], install));
  assert.equal(audit.metadata.vulnerabilities.total, 0);
  console.log('Fresh npm tarball install, bundled UUID, XLSX round-trip, telemetry import and production audit: PASS (0 known vulnerabilities)');
} finally {
  fs.rmSync(work, {recursive:true, force:true, maxRetries:10, retryDelay:100});
}
