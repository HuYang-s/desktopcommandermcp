import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function githubSlug(title) {
    return title.toLowerCase()
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .trim()
        .replace(/\s/g, '-');
}

function headings(markdown) {
    const used = new Set();
    const result = new Set();
    for (const match of markdown.matchAll(/^#{1,6}\s+(.+)$/gm)) {
        const title = match[1].replace(/\s+#+\s*$/, '').trim();
        const base = githubSlug(title);
        let slug = base;
        let suffix = 0;
        while (used.has(slug)) slug = base + '-' + (++suffix);
        used.add(slug);
        result.add(slug);
    }
    return result;
}

function checkMarkdownLinks(relativePath) {
    const filename = path.join(root, relativePath);
    const markdown = fs.readFileSync(filename, 'utf8');
    const errors = [];
    for (const match of markdown.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const raw = match[1].trim();
        if (/^(https?:|mailto:|tel:|data:)/i.test(raw)) continue;
        const hashIndex = raw.indexOf('#');
        const targetPath = (hashIndex < 0 ? raw : raw.slice(0, hashIndex)).split('?')[0];
        const anchor = hashIndex < 0 ? '' : decodeURIComponent(raw.slice(hashIndex + 1));
        const target = targetPath
            ? path.resolve(path.dirname(filename), decodeURIComponent(targetPath))
            : filename;
        if (!fs.existsSync(target)) {
            errors.push(relativePath + ': missing target ' + raw);
            continue;
        }
        if (anchor && fs.statSync(target).isFile()) {
            const targetMarkdown = fs.readFileSync(target, 'utf8');
            if (!headings(targetMarkdown).has(anchor)) {
                errors.push(relativePath + ': missing anchor ' + raw);
            }
        }
    }
    return errors;
}

test('README and release guide contain no broken local links or heading anchors', () => {
    const errors = [
        ...checkMarkdownLinks('README.md'),
        ...checkMarkdownLinks('PUBLISH.md'),
    ];
    assert.deepEqual(errors, []);
});

test('README links to repository-only documentation through upstream GitHub URLs for npm readers', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    const packageFiles = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).files || [];
    const relativeFiles = [];
    for (const match of readme.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const raw = match[1].trim();
        if (/^(https?:|mailto:|tel:|data:|#)/i.test(raw)) continue;
        const target = decodeURIComponent(raw.split('#')[0].split('?')[0]);
        const included = target === 'LICENSE' || packageFiles.some(rootPath => target === rootPath || target.startsWith(rootPath + '/'));
        if (target && !included) relativeFiles.push(target);
    }
    assert.deepEqual(relativeFiles, []);
});

test('README explains privilege boundaries and accurate update behavior', () => {
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    assert.ok(readme.includes('Desktop Commander is not a security sandbox.'));
    assert.ok(readme.includes('allowedDirectories'));
    assert.ok(readme.includes('blockedCommands'));
    assert.ok(readme.includes('Restarting alone does not pull a new image.'));
    assert.ok(!readme.includes('zero risk to your computer'));
    assert.ok(!readme.includes('automatically update to the latest version whenever you restart Claude'));
});

test('release guide and workflow clearly restrict official publishing to upstream', () => {
    const guide = fs.readFileSync(path.join(root, 'PUBLISH.md'), 'utf8');
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
    assert.ok(guide.includes('Upstream-only release authority'));
    assert.ok(guide.includes('HuYang-s/desktopcommandermcp'));
    assert.ok(workflow.includes('Official npm and MCP Registry publishing is disabled for forks.'));
    assert.ok(workflow.includes('Manual releases must be dispatched from main'));
    assert.ok(workflow.includes('node scripts/audit-release-bundle.cjs'));
    assert.ok(guide.includes('reviewed root lockfile'));
    assert.ok(guide.includes('Zod 4'));
});
