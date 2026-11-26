import path from 'node:path';
import { existsSync } from 'node:fs';

export async function resolveConnectorBrowser({ env = process.env, platform = process.platform, exists = existsSync, bundled } = {}) {
    const valid = p => typeof p === 'string' && path.isAbsolute(p) && exists(p);
    if (env.DC_BROWSER_EXECUTABLE) {
        if (!valid(env.DC_BROWSER_EXECUTABLE)) throw Error('DC_BROWSER_EXECUTABLE must point to an existing absolute browser executable');
        return env.DC_BROWSER_EXECUTABLE;
    }
    const candidates = [];
    if (platform === 'darwin') {
        candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
    } else if (platform === 'win32') {
        for (const root of [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter(Boolean)) {
            candidates.push(path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
        }
    }
    const installed = candidates.find(valid);
    if (installed) return installed;
    let downloaded;
    try {
        downloaded = bundled ? await bundled() : await (await import('puppeteer')).default.executablePath();
    } catch { /* report a clear actionable error below */ }
    if (valid(downloaded)) return downloaded;
    throw Error('Browser executable missing; install Chrome/Edge or set DC_BROWSER_EXECUTABLE to an existing absolute path');
}
