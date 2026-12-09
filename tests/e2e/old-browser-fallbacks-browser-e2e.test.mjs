// The login page in browsers older than the build's usual target: missing
// built-ins, no CSS cascade layers, blocked site storage, and a bundle that
// never starts. Each used to give a blank page, so nobody could log in.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { testBrowserOptions } from '../helpers/browser.mjs';

const projectRoot = path.resolve(import.meta.dirname, '../..');
const distDir = path.join(projectRoot, 'dist');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function runBuild() {
    if (process.env.MARCHCENTER_TEST_BUILD_READY === '1') return Promise.resolve();
    return new Promise((resolve, reject) => {
        const child = spawn('npm', ['run', 'build'], { cwd: projectRoot, shell: true, stdio: 'ignore' });
        child.on('exit', code => (code === 0 ? resolve() : reject(new Error(`vite build exited ${code}`))));
        child.on('error', reject);
    });
}

async function workerCsp() {
    const source = await fs.readFile(path.join(projectRoot, 'worker', 'index.js'), 'utf8');
    const list = source.match(/\[\s*"default-src 'self'"[\s\S]*?"manifest-src 'self'"\s*\]/)[0];
    return [...list.matchAll(/"([^"]+)"/g)].map(match => match[1]).join('; ');
}

let server;
let origin;
let browser;

before(async () => {
    await runBuild();
    const csp = await workerCsp();
    server = http.createServer(async (req, res) => {
        const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
        if (pathname.startsWith('/api/')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{}');
            return;
        }
        const file = path.join(distDir, pathname === '/' ? 'index.html' : pathname);
        try {
            const content = await fs.readFile(file);
            res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Security-Policy': csp });
            res.end(content);
        } catch {
            res.writeHead(404);
            res.end('not found');
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch(testBrowserOptions());
});

after(async () => {
    await browser?.close();
    await new Promise(resolve => server?.close(resolve));
});

async function openLogin(initScript, { blockBundle = false } = {}) {
    const context = await browser.newContext();
    const errors = [];
    if (initScript) await context.addInitScript(initScript);
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', message => { if (/Content Security Policy|Refused to/i.test(message.text())) errors.push(message.text()); });
    if (blockBundle) await page.route(/\/assets\/.*\.js$/, route => route.abort());
    await page.goto(origin, { waitUntil: 'load' });
    return { context, page, errors };
}

const loginFormShown = page => page.waitForSelector('input[type="password"]', { timeout: 15000 }).then(() => true, () => false);

test('the login page works without the newer built-ins old Chromium kernels lack', async () => {
    const { context, page, errors } = await openLogin(() => {
        delete Object.hasOwn;
        delete Array.prototype.at;
        delete String.prototype.at;
        delete globalThis.structuredClone;
        if (globalThis.crypto) delete Object.getPrototypeOf(globalThis.crypto).randomUUID;
    });
    try {
        assert.ok(await loginFormShown(page), `login form never appeared: ${errors.join(' | ')}`);
        assert.equal(await page.evaluate(() => Object.hasOwn({ a: 1 }, 'a')), true, 'polyfilled');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('browsers without cascade layers get the layer-free stylesheet, ahead of the main one', async () => {
    const { context, page, errors } = await openLogin(() => { delete window.CSSLayerBlockRule; });
    try {
        assert.ok(await loginFormShown(page));
        const sheets = await page.evaluate(() => [...document.querySelectorAll('link[rel="stylesheet"]')].map(link => ({
            href: link.getAttribute('href'), loaded: Boolean(link.sheet && link.sheet.cssRules.length)
        })));
        const legacyIndex = sheets.findIndex(sheet => /.legacy-[0-9a-f]+.css$/.test(sheet.href));
        assert.ok(legacyIndex >= 0, JSON.stringify(sheets));
        assert.ok(sheets[legacyIndex].loaded, 'the legacy sheet loads');
        assert.equal(sheets[legacyIndex + 1].href, sheets[legacyIndex].href.replace(/.legacy-[0-9a-f]+.css$/, '.css'));
        const layerRules = await page.evaluate(href => [...document.styleSheets].find(sheet => sheet.href?.endsWith(href))
            ? [...[...document.styleSheets].find(sheet => sheet.href.endsWith(href)).cssRules].filter(rule => rule.constructor.name.startsWith('CSSLayer')).length
            : -1, sheets[legacyIndex].href);
        assert.equal(layerRules, 0, 'no @layer left in the legacy sheet');
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('modern browsers do not load the layer-free stylesheet', async () => {
    const { context, page } = await openLogin(null);
    try {
        assert.ok(await loginFormShown(page));
        assert.equal(await page.locator('link[href*=".legacy-"]').count(), 0);
    } finally { await context.close(); }
});

test('the login page works when site storage is blocked', async () => {
    const { context, page, errors } = await openLogin(() => {
        for (const name of ['localStorage', 'sessionStorage']) {
            Object.defineProperty(window, name, { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } });
        }
    });
    try {
        assert.ok(await loginFormShown(page), `login form never appeared: ${errors.join(' | ')}`);
        assert.deepEqual(errors, []);
    } finally { await context.close(); }
});

test('a bundle that never starts shows a switch-browser message instead of a blank page', async () => {
    const { context, page } = await openLogin(null, { blockBundle: true });
    try {
        await page.waitForFunction(() => /页面没能在当前浏览器中运行/.test(document.body.innerText), null, { timeout: 15000 });
        assert.match(await page.innerText('#root'), /极速模式/);
    } finally { await context.close(); }
});
