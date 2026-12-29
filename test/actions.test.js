import test from 'node:test';
import assert from 'node:assert/strict';

import { sortWindow, groupToWindow, undoSorted, UndoState } from '../lib/actions.js';
import { fakeTabs, fakeWindows, makeTab } from './fakes.js';

/**
 * Every method an orchestrator is allowed to call on `tabs`.
 * Anything else — `reload` above all — is a regression.
 */
const ALLOWED_TABS_METHODS = new Set(['query', 'move', 'update', 'remove']);

/**
 * Fail if an orchestrator reached for a method outside the adapter
 * surface.
 * @param {object} tabs a fake tabs namespace
 */
function assertOnlyAllowedCalls (tabs) {
    for (const [method] of tabs.log) {
        assert.ok(ALLOWED_TABS_METHODS.has(method),
            `unexpected tabs.${method} call`);
    }
}

test('sorting issues single-tab moves in descending target order', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://zeta.example/z', { index: 0 }),
        makeTab(2, 'https://alpha.example/a', { index: 1 }),
        makeTab(3, 'https://zeta.example/a', { index: 2 }),
    ]);

    const { moves } = await sortWindow(
        { tabs, prefs: { includePinned: false } }, 1);

    const indices = moves.map(move => move.index);
    assert.deepEqual(indices, [...indices].sort((a, b) => b - a));

    /* A single array move would be one `move` call with an array id;
     * the fixed build never does that. */
    const moveCalls = tabs.log.filter(([method]) => method === 'move');
    assert.equal(moveCalls.length, moves.length);
    for (const [, id] of moveCalls) assert.equal(typeof id, 'number');

    assertOnlyAllowedCalls(tabs);
});

test('sorting never reloads a tab (#2)', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://b.example/', { index: 0 }),
        makeTab(2, 'https://a.example/', { index: 1 }),
    ]);
    await sortWindow({ tabs, prefs: { includePinned: false } }, 1);
    assertOnlyAllowedCalls(tabs);
});

test('sorting leaves pinned tabs alone when they are excluded', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://zzz.example/', { index: 0, pinned: true }),
        makeTab(2, 'https://bbb.example/', { index: 1 }),
        makeTab(3, 'https://aaa.example/', { index: 2 }),
    ]);

    await sortWindow({ tabs, prefs: { includePinned: false } }, 1);

    const order = tabs.tabs.sort((a, b) => a.index - b.index).map(t => t.id);
    assert.deepEqual(order, [1, 3, 2]);
});

test('sorting a 600-tab window completes and reorders (#15)', async () => {
    const initial = [];
    for (let i = 0; i < 600; i++) {
        const host = `h${String(599 - i).padStart(3, '0')}.example`;
        initial.push(makeTab(i, `https://${host}/`, { index: i }));
    }
    const tabs = fakeTabs(initial);

    const { moves } = await sortWindow(
        { tabs, prefs: { includePinned: false } }, 1);

    assert.ok(moves.length > 0);
    assertOnlyAllowedCalls(tabs);

    /* The window ends up in sorted order. */
    const order = tabs.tabs.sort((a, b) => a.index - b.index);
    const hosts = order.map(tab => new URL(tab.url).hostname);
    assert.deepEqual(hosts, [...hosts].sort());
});

test('grouping to a new window creates it around the seed and never reloads (#2)', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://dildo.biz/b', { index: 0 }),
        makeTab(2, 'https://dildo.biz/a', { index: 1 }),
        makeTab(3, 'https://other.example/', { index: 2 }),
    ]);
    const windows = fakeWindows();

    const targets = await tabs.query({});
    const result = await groupToWindow(
        { tabs, windows }, targets.filter(tab => tab.id !== 3), false, false);

    /* A window was created seeded with the first tab. */
    assert.deepEqual(windows.log[0], ['create', { tabId: 2 }]);
    assert.equal(result.windowId, 10);
    assert.deepEqual(result.placed, [2, 1]);

    assertOnlyAllowedCalls(tabs);
});

test('grouping re-pins tabs after a cross-window move (#17)', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://a.example/', { index: 0, pinned: true }),
        makeTab(2, 'https://b.example/', { index: 1 }),
    ]);
    const windows = fakeWindows();

    const targets = [
        { ...tabs.tabs[0], windowId: 2 },
        { ...tabs.tabs[1], windowId: 2 },
    ];

    const result = await groupToWindow(
        { tabs, windows }, targets, false, true);

    /* Pin state does not survive the move, so it is re-applied. */
    const updates = tabs.log.filter(([method]) => method === 'update');
    assert.deepEqual(updates, [['update', 1, { pinned: true }]]);
    assert.deepEqual(result.placed, [1, 2]);
});

test('grouping does not touch pin state when pinned tabs are excluded', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://a.example/', { index: 0, pinned: false }),
        makeTab(2, 'https://b.example/', { index: 1 }),
    ]);
    const windows = fakeWindows();

    await groupToWindow({ tabs, windows }, tabs.tabs, false, false);

    const updates = tabs.log.filter(([method]) => method === 'update');
    assert.deepEqual(updates, [], 'no update calls expected');
});

test('grouping into a recycled window appends after the existing tabs', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://a.example/', { index: 0 }),
        makeTab(2, 'https://b.example/', { index: 1 }),
        makeTab(3, 'https://c.example/', { index: 2 }),
    ]);
    const windows = fakeWindows();

    await groupToWindow({ tabs, windows }, [tabs.tabs[0], tabs.tabs[2]],
        true, false);

    /* No window was created. */
    assert.equal(windows.log.length, 0);
    /* The moved tab landed after the untouched one. */
    const order = tabs.tabs.sort((a, b) => a.index - b.index).map(t => t.id);
    assert.deepEqual(order, [1, 2, 3]);
});

test('grouping an empty set does nothing', async () => {
    const tabs = fakeTabs([]);
    const windows = fakeWindows();
    const result = await groupToWindow({ tabs, windows }, [], false, false);
    assert.deepEqual(result, { windowId: null, placed: [] });
    assert.equal(tabs.log.length, 0);
});
