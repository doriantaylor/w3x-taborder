import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/**
 * The source manifest, parsed.
 * @returns {Promise<object>}
 */
async function manifest () {
    return JSON.parse(await readFile(
        new URL('../manifest.json', import.meta.url), 'utf8'));
}

test('the source manifest is valid MV3', async () => {
    const m = await manifest();
    assert.equal(m.manifest_version, 3);
    assert.equal(typeof m.name, 'string');
    assert.match(m.version, /^\d+\.\d+\.\d+$/);
    assert.equal(typeof m.description, 'string');
});

test('bookmarks are optional and never requested up front (#12, AC.10)', async () => {
    const m = await manifest();
    assert.ok(m.optional_permissions.includes('bookmarks'),
        'bookmarks must be declared optional');
    assert.equal(m.permissions.includes('bookmarks'), false,
        'a fresh install must not request bookmark access');
});

test('the permission set is the one both engines accept', async () => {
    const m = await manifest();
    assert.deepEqual(m.permissions, ['tabs', 'storage', 'contextMenus']);
    /* `menus` is Firefox-only and was redundant with contextMenus;
     * `webNavigation` was an unused leftover. */
    assert.equal(m.permissions.includes('menus'), false);
    assert.equal(m.permissions.includes('webNavigation'), false);
});

test('the background declares both a service worker and scripts', async () => {
    const m = await manifest();
    assert.equal(m.background.service_worker, 'background.js');
    assert.deepEqual(m.background.scripts, ['background.js']);
    assert.equal(m.background.type, 'module');
});

test('the options page is an HTML page, not the old XHTML prefs', async () => {
    const m = await manifest();
    assert.equal(m.options_ui.page, 'options.html');
});

test('the toolbar action uses PNG icons', async () => {
    const m = await manifest();
    /* Chrome does not reliably render SVG toolbar icons, so the
     * action keeps PNGs even though an SVG exists in icons/. */
    for (const path of Object.values(m.action.default_icon)) {
        assert.match(path, /\.png$/);
    }
    assert.equal(typeof m.action.default_title, 'string');
});

test('the source manifest keeps the Gecko id and the Firefox floor', async () => {
    const m = await manifest();
    assert.equal(
        m.browser_specific_settings.gecko.id,
        '{99d1b038-84d5-4cf3-a785-9dad767ca337}');
    assert.equal(m.browser_specific_settings.gecko.strict_min_version, '128.0');
});

test('the AMO data-collection declaration is present and honest', async () => {
    const m = await manifest();
    const decl = m.browser_specific_settings.gecko.data_collection_permissions;

    /* AMO requires this for new extensions. The extension collects
     * nothing: it has no network code at all, and the optional
     * bookmarks permission exists so tabs can be filed at the user's
     * request, not so anything can be read out and sent. `none` is
     * therefore the truthful value. */
    assert.deepEqual(decl, { required: ['none'] });

    /* The pair has to stay consistent: Firefox 127 and below *errors*
     * on this property rather than ignoring it, so a floor at or below
     * 127 with the declaration present would be a manifest that refuses
     * to install. */
    const floor = Number(
        m.browser_specific_settings.gecko.strict_min_version.split('.')[0]);
    assert.ok(floor > 127,
        `a floor of ${floor} errors on data_collection_permissions`);
});
