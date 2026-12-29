/* Load the built Chrome package into a real Chromium and check that it
 * boots.
 *
 * This is a smoke test, not a harness: it answers "does the extension
 * load at all, does the service worker start, and does the options
 * page render" — the three failures that only appear in a browser. It
 * drives the unpacked build output, not the sources.
 *
 * It leans on tooling that happens to be present in this environment
 * (playwright from a neighbouring project, and the Chromium build it
 * cached) rather than adding a dependency to this repo, so it is not
 * wired into `npm test`. Run it by hand:
 *
 *     node scripts/smoke.mjs
 *
 * Exits non-zero if the extension fails to load.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { buildTarget, loadConfig } from './build.mjs';
import { menuContexts } from '../lib/menus.js';

/* playwright lives in a neighbouring project's node_modules; reaching
 * for it here keeps the extension dependency-free. */
const REQUIRE_BASES = [
    '/home/polytoken/work/js-xhtml-module-shim/',
    join(homedir(), 'work', 'js-xhtml-module-shim') + '/',
];

/**
 * Load playwright from whichever base has it.
 * @returns {object|null}
 */
function loadPlaywright () {
    for (const base of REQUIRE_BASES) {
        try {
            return createRequire(base)('playwright');
        }
        catch {
            /* try the next one */
        }
    }
    return null;
}

/**
 * The unpacked build directory for a target.
 * @param {string} target
 * @returns {Promise<string>}
 */
async function unpackedExtension (target) {
    const config = await loadConfig();
    const built = await buildTarget(target, config);
    const { unzipSync } = await import('fflate');
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { readFile } = await import('node:fs/promises');

    const dir = await mkdtemp(join(tmpdir(), `taborder-${target}-`));
    const files = unzipSync(new Uint8Array(await readFile(built.path)));

    for (const [name, bytes] of Object.entries(files)) {
        const path = join(dir, name);
        await mkdir(join(path, '..'), { recursive: true });
        await writeFile(path, bytes);
    }

    return dir;
}

async function main () {
    const playwright = loadPlaywright();
    if (!playwright) {
        console.error('playwright not found; skipping smoke test');
        return 2;
    }

    const extension = await unpackedExtension('chrome');
    const profile = await mkdtemp(join(tmpdir(), 'taborder-profile-'));

    console.log(`extension: ${extension}`);

    const context = await playwright.chromium.launchPersistentContext(
        profile, {
            /* `channel: 'chromium'` picks the full browser rather than
             * playwright's default headless shell, which cannot load
             * extensions at all. Without it the extension simply never
             * registers and the service worker never appears. */
            channel: 'chromium',
            headless: true,
            args: [
                `--disable-extensions-except=${extension}`,
                `--load-extension=${extension}`,
            ],
        });

    try {
        console.log(`chromium: ${context.browser()?.version() || 'unknown'}`);

        /* Collect anything the worker logs as an error: an import that
         * fails, a rejected promise nobody caught, and so on. A worker
         * can boot and still be broken. */
        const errors = [];

        /* The service worker registers from the manifest. Waiting for
         * it is the boot check: if the manifest were invalid, or the
         * background script threw on import, there would be no worker. */
        const worker = context.serviceWorkers()[0] ||
            await context.waitForEvent('serviceworker', { timeout: 20000 });
        console.log(`service worker: ${worker.url()}`);

        worker.on('console', message => {
            if (message.type() === 'error') errors.push(message.text());
        });

        const id = new URL(worker.url()).host;

        /* The install handler writes the storage defaults and builds
         * the static menu skeleton. Give it a moment, then read back. */
        await new Promise(resolve => setTimeout(resolve, 1500));

        const defaults = await worker.evaluate(
            () => chrome.storage.sync.get(['context-menu', 'pinned-tabs']));
        console.log(`storage defaults: ${JSON.stringify(defaults)}`);

        /* Exercise the options page through the extension's own
         * origin, which is also the only place its modules resolve. */
        const page = await context.newPage();
        await page.goto(`chrome-extension://${id}/options.html`);

        const checkboxes = await page.locator('input[type="checkbox"]').count();
        const heading = await page.locator('h1').textContent();
        const grantVisible = await page.locator('#grant').isVisible();
        console.log(`options page: ${checkboxes} checkboxes, ` +
            `heading "${heading.trim()}", grant button ` +
            `${grantVisible ? 'shown' : 'hidden'}`);

        /* The mapping section stays out of reach until the permission
         * is granted, which is the whole point of it being optional. */
        const mappingHidden = !await page.locator('#mapping-section').isVisible();
        console.log(`mapping section hidden before grant: ${mappingHidden}`);

        console.log(`worker errors: ${errors.length}`);
        for (const error of errors) console.log(`  ${error}`);

        /* Report which menu context path this Chromium takes. */
        const hasTabContext = await worker.evaluate(
            () => Boolean(chrome.contextMenus.ContextType &&
                chrome.contextMenus.ContextType.TAB));
        console.log(`tab context supported: ${hasTabContext}`);
        console.log(`menu contexts: ${menuContexts({
            ContextType: hasTabContext ? { TAB: 'tab' } : {},
        }).join(', ')}`);

        if (errors.length > 0) throw new Error('worker logged errors');
        if (defaults['context-menu'] !== true) throw new Error('defaults missing');
        if (defaults['pinned-tabs'] !== false) throw new Error('defaults wrong');
        if (checkboxes !== 2) throw new Error('options page did not render');
        if (!mappingHidden) throw new Error('mapping shown without permission');
        if (!hasTabContext) {
            console.log('NOTE: this Chromium is below the M150 tab-context ' +
                'floor; the fallback path would be used.');
        }

        console.log('SMOKE OK');
    }
    finally {
        await context.close();
        await rm(extension, { recursive: true, force: true });
        await rm(profile, { recursive: true, force: true });
    }
}

main().catch(error => {
    console.error('SMOKE FAILED');
    console.error(error);
    process.exitCode = 1;
});

void existsSync;
