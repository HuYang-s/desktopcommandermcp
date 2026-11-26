// Installed in the real server by test/helpers/server-modules.js with hookArgs()
// when a test holds a package back or makes it fail once:
// - DC_TEST_HOLD_PACKAGE: an import() of it doesn't resolve until the file
//   DC_TEST_HOLD_RELEASE exists, so that package stays "still loading"
//   (a require() can't be held: package-load-preload.mjs fails it instead)
// - DC_TEST_FAIL_PACKAGE_ONCE: the first ES module of the server's own copy of
//   it (node_modules/<package> in its working folder) that loads fails, as a
//   broken package does (DC_TEST_FAILED_MARKER records that it did); a
//   CommonJS one fails in package-load-preload.mjs. DC_TEST_FAIL_ONLY=require
//   leaves ES modules alone.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HELD = process.env.DC_TEST_HOLD_PACKAGE;
const RELEASE = process.env.DC_TEST_HOLD_RELEASE;
const FAIL_ONCE = process.env.DC_TEST_FAIL_PACKAGE_ONCE;
const FAILED_MARKER = process.env.DC_TEST_FAILED_MARKER;
const FAIL_IMPORTS = process.env.DC_TEST_FAIL_ONLY !== 'require';
// Its real path, as Node names its files (node_modules can be a link)
const PACKAGE_URL = FAIL_ONCE && `${pathToFileURL(fs.realpathSync(path.join(process.cwd(), 'node_modules', FAIL_ONCE))).href}/`;

export async function resolve(specifier, context, nextResolve) {
  const resolved = await nextResolve(specifier, context);
  if (specifier === HELD) {
    // Hold module evaluation, not the loader thread. Node on Windows can
    // synchronously wait on its loader when an unrelated require() runs.
    // The real package's import still cannot resolve until release, while
    // the loader remains free to resolve other modules.
    const source = [
      'import fs from "node:fs";',
      'import { setTimeout as delay } from "node:timers/promises";',
      'export * from ' + JSON.stringify(resolved.url) + ';',
      'while (!fs.existsSync(' + JSON.stringify(RELEASE) + ')) await delay(25);',
    ].join('\n');
    return { url: 'data:text/javascript,' + encodeURIComponent(source), shortCircuit: true };
  }
  return resolved;
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (FAIL_ONCE && FAIL_IMPORTS && result.format === 'module' && url.startsWith(PACKAGE_URL) && !fs.existsSync(FAILED_MARKER)) {
    fs.writeFileSync(FAILED_MARKER, '');
    throw new Error(`${FAIL_ONCE} failed to load (test)`);
  }
  return result;
}
