import test from 'node:test';
import assert from 'node:assert/strict';

import { sortWindow, undoSorted, UndoState } from '../lib/actions.js';
import { fakeTabs, makeTab } from './fakes.js';

/**
 * A window in deliberately unsorted order.
 * @returns {object}
 */
function windowed () {
    return fakeTabs([
        makeTab(1, 'https://zeta.example/z', { index: 0 }),
        makeTab(2, 'https://alpha.example/a', { index: 1 }),
        makeTab(3, 'https://zeta.example/a', { index: 2 }),
    ]);
}

/**
 * The window's tab ids in index order.
 * @param {object} tabs a fake tabs namespace
 * @returns {number[]}
 */
function order (tabs) {
    return [...tabs.tabs].sort((a, b) => a.index - b.index).map(tab => tab.id);
}

test('a sort offers an undo and restores the original order (#13)', async () => {
    const tabs = windowed();
    const undo = new UndoState();
    const before = order(tabs);

    await sortWindow({ tabs, prefs: { includePinned: false }, undo }, 1);
    assert.notDeepEqual(order(tabs), before, 'the sort should reorder');
    assert.equal(undo.available, true);

    assert.equal(await undoSorted({ tabs, undo }), true);
    assert.deepEqual(order(tabs), before);
});

test('restoring consumes the snapshot, so undo is one-shot', async () => {
    const tabs = windowed();
    const undo = new UndoState();

    await sortWindow({ tabs, prefs: { includePinned: false }, undo }, 1);
    await undoSorted({ tabs, undo });

    assert.equal(undo.available, false);
    /* A second undo does nothing. */
    assert.equal(await undoSorted({ tabs, undo }), false);
});

test('the sort does not invalidate its own snapshot', async () => {
    /* The sort's moves would raise tab-moved events, which in the
     * background script call `invalidate`. The guard must keep them
     * from dropping the snapshot the sort just took. */
    const tabs = windowed();
    const undo = new UndoState();

    const originalMove = tabs.move.bind(tabs);
    tabs.move = async (id, spec) => {
        /* Simulate the event the browser would fire. */
        undo.invalidate();
        return originalMove(id, spec);
    };

    await sortWindow({ tabs, prefs: { includePinned: false }, undo }, 1);
    assert.equal(undo.available, true, 'self-moves must be exempt');
});

test('a structural change outside the guard invalidates the snapshot', async () => {
    const tabs = windowed();
    const undo = new UndoState();

    await sortWindow({ tabs, prefs: { includePinned: false }, undo }, 1);
    assert.equal(undo.available, true);

    /* Tabs created, removed, moved, attached, detached or replaced
     * all clear it. */
    assert.equal(undo.invalidate(), true);
    assert.equal(undo.available, false);
});

test('invalidating when there is nothing to invalidate is a no-op', () => {
    const undo = new UndoState();
    assert.equal(undo.invalidate(), false);
});

test('the guard suppresses invalidation for the duration of an apply', async () => {
    const undo = new UndoState();
    undo.capture([
        makeTab(1, 'https://a.example/', { index: 0 }),
        makeTab(2, 'https://b.example/', { index: 1 }),
    ]);

    undo.beginApply();
    assert.equal(undo.invalidate(), false, 'exempt while applying');
    assert.equal(undo.available, true);
    undo.endApply();

    assert.equal(undo.invalidate(), true, 'dropped once the guard lifts');
});

test('an undo restores a window sorted with pinned tabs excluded', async () => {
    const tabs = fakeTabs([
        makeTab(1, 'https://zzz.example/', { index: 0, pinned: true }),
        makeTab(2, 'https://bbb.example/', { index: 1 }),
        makeTab(3, 'https://aaa.example/', { index: 2 }),
    ]);
    const undo = new UndoState();
    const before = order(tabs);

    await sortWindow({ tabs, prefs: { includePinned: false }, undo }, 1);
    assert.deepEqual(order(tabs), [1, 3, 2]);

    await undoSorted({ tabs, undo });
    assert.deepEqual(order(tabs), before);
});

test('a second sort replaces the first snapshot rather than stacking', async () => {
    const tabs = windowed();
    const undo = new UndoState();
    const before = order(tabs);

    await sortWindow({ tabs, prefs: { includePinned: false }, undo }, 1);
    const afterFirst = order(tabs);

    /* Sort again with the window already sorted: the snapshot now
     * describes the sorted state, so undo must not reach back past
     * it to the original. */
    await sortWindow({ tabs, prefs: { includePinned: false }, undo }, 1);
    await undoSorted({ tabs, undo });

    assert.deepEqual(order(tabs), afterFirst);
    assert.notDeepEqual(order(tabs), before);
});

test('sorting without an undo state still works', async () => {
    const tabs = windowed();
    const { moves } = await sortWindow(
        { tabs, prefs: { includePinned: false } }, 1);
    assert.ok(moves.length > 0);
    assert.deepEqual(order(tabs), [2, 3, 1]);
});
