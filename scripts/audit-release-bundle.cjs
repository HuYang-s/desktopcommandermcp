'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const bundleDir = path.resolve(process.cwd(), 'mcpb-bundle');
if (!fs.existsSync(path.join(bundleDir, 'package.json')) ||
    !fs.existsSync(path.join(bundleDir, 'package-lock.json'))) {
    console.error('MCPB production bundle not found. Run npm run build:mcpb first.');
    process.exit(2);
}

console.log('Auditing the production dependencies staged in mcpb-bundle...');
const result = spawnSync('npm', ['audit', '--omit=dev', '--audit-level=high'], {
    cwd: bundleDir,
    stdio: 'inherit',
    env: process.env,
});
if (result.error) {
    console.error('Could not start npm audit:', result.error.message);
    process.exit(2);
}
process.exit(result.status ?? 2);
