import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
    loadConfig, applyOverlay, collect, buildTarget, parseTargets,
} from '../scripts/build.mjs';
import { unzipSync } from 'fflate';

/**
 * Unzip a package into its manifest and a map of member names.
 * @param {Uint8Array} bytes
 * @returns {{ manifest: object, names: string[], files: Record<string, Uint8Array> }}
 */
function unpack (bytes) {
    const files = unzipSync(bytes);
    const names = Object.keys(files).sort();
    const manifest = JSON.parse(new TextDecoder().decode(files['manifest.json']));
    return { manifest, names, files };
}

test('both targets build (AC.1)', async () => {
    const config = await loadConfig();
    assert.deepEqual(Object.keys(config.targets).sort(), ['chrome', 'firefox']);

    for (const target of Object.keys(config.targets)) {
        const result = await buildTarget(target, config);
        assert.ok(result.bytes.length > 0, `${target} produced no bytes`);
        const { names } = unpack(result.bytes);
        assert.ok(names.includes('manifest.json'));
        assert.ok(names.includes('background.js'));
    }
});

test('the Gecko block is present for Firefox and absent for Chrome (AC.1)', async () => {
    const config = await loadConfig();

    const firefox = unpack((await buildTarget('firefox', config)).bytes);
    const chrome = unpack((await buildTarget('chrome', config)).bytes);

    assert.ok(firefox.manifest.browser_specific_settings,
        'firefox keeps the gecko id');
    assert.equal(chrome.manifest.browser_specific_settings, undefined,
        'chrome drops the gecko id');

    /* The overlays must not disturb anything else. */
    const { browser_specific_settings: gecko, ...rest } = firefox.manifest;
    assert.deepEqual(chrome.manifest, rest);
    void gecko;
});

test('packages carry the same file set', async () => {
    const config = await loadConfig();
    const firefox = unpack((await buildTarget('firefox', config)).bytes);
    const chrome = unpack((await buildTarget('chrome', config)).bytes);
    assert.deepEqual(firefox.names, chrome.names);
});

test('packages exclude tests, scripts and build output (AC.1)', async () => {
    const config = await loadConfig();
    const { names } = unpack((await buildTarget('firefox', config)).bytes);

    for (const name of names) {
        assert.equal(name.startsWith('test/'), false, `test file ${name} shipped`);
        assert.equal(name.startsWith('scripts/'), false, `build file ${name} shipped`);
        assert.equal(name.startsWith('dist/'), false, `build output ${name} shipped`);
        assert.equal(name.startsWith('node_modules/'), false);
    }

    /* Every module the background imports is present, since a missing
     * one is a load-time failure rather than a runtime one. */
    assert.ok(names.includes('lib/dismiss.js'));
    assert.ok(names.includes('lib/menus.js'));
    assert.ok(names.includes('lib/actions.js'));
});

test('every icon the manifest names is in the package (AC.1)', async () => {
    const config = await loadConfig();
    const { manifest, names } = unpack((await buildTarget('chrome', config)).bytes);

    for (const path of Object.values(manifest.icons)) {
        assert.ok(names.includes(path), `${path} missing from package`);
    }
    for (const path of Object.values(manifest.action.default_icon)) {
        assert.ok(names.includes(path), `${path} missing from package`);
    }
});

test('the packaged manifest stays valid MV3 (AC.1)', async () => {
    const config = await loadConfig();
    const { manifest } = unpack((await buildTarget('chrome', config)).bytes);

    assert.equal(manifest.manifest_version, 3);
    assert.equal(manifest.background.service_worker, 'background.js');
    assert.equal(manifest.background.type, 'module');
});

test('rebuilds are byte-identical (AC.1)', async () => {
    const config = await loadConfig();
    const first = await buildTarget('firefox', config);
    const second = await buildTarget('firefox', config);

    assert.deepEqual(
        [...first.bytes], [...second.bytes],
        'a rebuild produced different bytes');
});

test('applyOverlay drops and keeps deliberately', () => {
    const manifest = { manifest_version: 3, browser_specific_settings: { gecko: {} } };
    assert.equal(
        'browser_specific_settings' in
            applyOverlay(manifest, { drop: ['browser_specific_settings'] }),
        false);
    /* The input is not mutated. */
    assert.ok(manifest.browser_specific_settings);
});

test('collect substitutes the target manifest for the source one', async () => {
    const config = await loadConfig();
    const firefox = await collect('firefox', config);
    const chrome = await collect('chrome', config);

    const source = await readFile(
        new URL('../manifest.json', import.meta.url), 'utf8');
    const sourceManifest = JSON.parse(source);

    const firefoxManifest = JSON.parse(
        new TextDecoder().decode(firefox['manifest.json']));
    const chromeManifest = JSON.parse(
        new TextDecoder().decode(chrome['manifest.json']));

    /* Firefox is the source manifest, formatted. */
    assert.deepEqual(firefoxManifest, sourceManifest);
    assert.equal(chromeManifest.browser_specific_settings, undefined);
});

test('an unknown target is a loud error, not a silent skip', async () => {
    const config = await loadConfig();
    await assert.rejects(() => buildTarget('netscape', config), /no such build target/);
});

test('--target selects one target; its absence selects all', async () => {
    const config = await loadConfig();
    assert.deepEqual(parseTargets(['--target', 'firefox'], config), ['firefox']);
    assert.deepEqual(parseTargets(['--target=chrome'], config), ['chrome']);
    assert.deepEqual(
        parseTargets([], config).sort(), ['chrome', 'firefox']);
});
