import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

/**
 * Read a repository file and assert it is non-trivial.
 * @param {string} path
 * @returns {Promise<string>}
 */
async function substantial (path) {
    const url = new URL(`../${path}`, import.meta.url);
    const { size } = await stat(url);
    assert.ok(size > 200, `${path} exists but is nearly empty`);

    const text = await readFile(url, 'utf8');
    assert.ok(text.trim().length > 0, `${path} is blank`);
    return text;
}

test('the README documents the feature set and both version floors (AC.12)', async () => {
    const text = await substantial('README.md');

    /* Every user-visible feature is described. */
    for (const feature of ['Sort by domain', 'Group tabs to a window',
        'Dismiss tabs to bookmarks', 'Undo the last sort']) {
        assert.match(text, new RegExp(feature, 'i'),
            `README does not mention ${feature}`);
    }

    /* And the two floors, since a reader who installs on an older
     * build gets a confusing failure otherwise. */
    assert.match(text, /Firefox 121/);
    assert.match(text, /Chromium 150/);

    /* The one behaviour that changed with the menu rework. */
    assert.match(text, /active tab/,
        'README must state the active-tab menu semantics');

    /* And why bookmarks is optional. */
    assert.match(text, /optional/i);
});

test('the issue responses cover all eight issues plus listing copy (AC.12)', async () => {
    const text = await substantial('docs/issue-responses.md');

    for (const issue of ['#2', '#7', '#11', '#12', '#13', '#15', '#17', '#18']) {
        assert.ok(text.includes(`## ${issue}`),
            `no response drafted for ${issue}`);
    }

    assert.match(text, /listing copy/i);
});

test('the manual checks file is a usable checklist (AC.12)', async () => {
    const text = await substantial('MANUAL-CHECKS.md');

    /* It must be honest about what was not run. */
    assert.match(text, /Firefox/);
    assert.match(text, /Chromium/);

    /* The two checks the plan calls out specifically. */
    assert.match(text, /disable/i,
        'must include the Firefox disable/reenable menu check');
    assert.match(text, /still pinned/i,
        'must include the cross-window pinned-tab check');

    /* Steps, not prose. */
    const rows = text.split('\n').filter(line => /^\| [FC]\d+ /.test(line));
    assert.ok(rows.length >= 20, `expected a real checklist, got ${rows.length} rows`);

    /* Every row has a Result column to fill in. */
    for (const row of rows) {
        assert.match(row, /\| *\|$/, `row has no empty Result cell: ${row}`);
    }
});

test('the retired chrome checklist is gone', async () => {
    await assert.rejects(
        () => stat(new URL('../chrome-diff.org', import.meta.url)),
        /ENOENT/);
});
