import test from 'node:test';
import assert from 'node:assert/strict';

import {
    compareTabs, sortTabs, movePlan, targetOrder, applyMoves,
    snapshot, restorePlan,
} from '../lib/sort.js';

/**
 * Build a tab-like record.
 * @param {number} id
 * @param {number} index
 * @param {string} url
 * @param {{ pinned?: boolean, lastAccessed?: number }} [extra]
 * @returns {object}
 */
function tab (id, index, url, extra = {}) {
    return {
        id,
        index,
        url,
        windowId: 1,
        pinned: Boolean(extra.pinned),
        lastAccessed: extra.lastAccessed || 0,
    };
}

/**
 * A window whose current order is deliberately unlike the sorted one.
 * @returns {object[]}
 */
function shuffledWindow () {
    return [
        tab(10, 0, 'https://zeta.example/z'),
        tab(11, 1, 'https://alpha.example/a'),
        tab(12, 2, 'https://zeta.example/a'),
        tab(13, 3, 'https://alpha.example/b'),
    ];
}

test('compareTabs puts pinned tabs first regardless of URL', () => {
    const pinned = tab(1, 0, 'https://zzz.example/', { pinned: true });
    const loose = tab(2, 1, 'https://aaa.example/');
    assert.ok(compareTabs(pinned, loose) < 0);
    assert.ok(compareTabs(loose, pinned) > 0);
});

test('compareTabs breaks URL ties by most recent access', () => {
    const older = tab(1, 0, 'https://example.com/', { lastAccessed: 100 });
    const newer = tab(2, 1, 'https://example.com/', { lastAccessed: 200 });
    assert.ok(compareTabs(newer, older) < 0);
});

test('compareTabs treats an uncommitted tab as about:blank', () => {
    const blank = tab(1, 0, '');
    const real = tab(2, 1, 'https://example.com/');
    /* about: ranks last, so a URL-less tab sorts after a real one. */
    assert.ok(compareTabs(blank, real) > 0);
});

test('sortTabs does not mutate its input', () => {
    const input = shuffledWindow();
    const copy = [...input];
    sortTabs(input);
    assert.deepEqual(input, copy);
});

test('the move plan realizes the sorted order', () => {
    const tabs = shuffledWindow();
    const plan = movePlan(tabs);
    const ids = tabs.map(t => t.id);

    assert.deepEqual(
        applyMoves(ids, plan),
        targetOrder(tabs));
});

test('move plans are emitted in descending target-index order', () => {
    const plan = movePlan(shuffledWindow());
    const indices = plan.map(move => move.index);
    const descending = [...indices].sort((a, b) => b - a);
    assert.deepEqual(indices, descending);
});

test('a window already in order produces no moves', () => {
    const tabs = shuffledWindow();
    const sorted = sortTabs(tabs).map((t, i) => ({ ...t, index: i }));
    assert.deepEqual(movePlan(sorted), []);
});

test('with pinned excluded, pinned tabs stay put', () => {
    const tabs = [
        tab(1, 0, 'https://zzz.example/', { pinned: true }),
        tab(2, 1, 'https://mmm.example/'),
        tab(3, 2, 'https://aaa.example/'),
    ];
    const plan = movePlan(tabs, { includePinned: false });

    /* Nothing targets a pinned slot. */
    for (const move of plan) assert.ok(move.index >= 1, 'targets unpinned block');
    for (const move of plan) assert.notEqual(move.id, 1);

    /* The pinned tab is still first, and the unpinned pair is sorted. */
    assert.deepEqual(applyMoves([1, 2, 3], plan), [1, 3, 2]);
});

test('excluded pinned tabs do not shift the unpinned target indices', () => {
    /* Two pinned tabs, so the unpinned block starts at index 2. The
     * old code moved to absolute indices while skipping pinned tabs,
     * double-counting their slots; the block offset is the fix. */
    const tabs = [
        tab(1, 0, 'https://zzz.example/', { pinned: true }),
        tab(2, 1, 'https://yyy.example/', { pinned: true }),
        tab(3, 2, 'https://mmm.example/'),
        tab(4, 3, 'https://aaa.example/'),
    ];
    const plan = movePlan(tabs);
    const result = applyMoves([1, 2, 3, 4], plan);

    assert.deepEqual(result, [1, 2, 4, 3]);
    /* The last-targeted slot is the window's final index. */
    assert.equal(Math.max(...plan.map(m => m.index)), 3);
});

test('with pinned included, pinned tabs sort among themselves and stay pinned', () => {
    const tabs = [
        tab(1, 0, 'https://zzz.example/', { pinned: true }),
        tab(2, 1, 'https://aaa.example/', { pinned: true }),
        tab(3, 2, 'https://mmm.example/'),
    ];
    const plan = movePlan(tabs, { includePinned: true });
    assert.deepEqual(applyMoves([1, 2, 3], plan), [2, 1, 3]);
});

test('a 600-tab window produces a well-formed descending plan (#15)', () => {
    const tabs = [];
    for (let i = 0; i < 600; i++) {
        /* Deliberately adversarial: the sorted order is the exact
         * reverse of the current one, with hosts zero-padded so the
         * lexical order is the numeric order. */
        const host = `h${String(599 - i).padStart(3, '0')}.example`;
        tabs.push(tab(i, i, `https://${host}/`));
    }

    const plan = movePlan(tabs);
    const ids = tabs.map(t => t.id);

    /* Well-formed: every move carries a live id and a valid index,
     * and the targets descend. */
    for (const move of plan) {
        assert.ok(Number.isInteger(move.id));
        assert.ok(move.index >= 0 && move.index < tabs.length);
        assert.ok(ids.includes(move.id));
    }
    const indices = plan.map(move => move.index);
    assert.deepEqual(indices, [...indices].sort((a, b) => b - a));

    /* And it actually sorts. */
    const result = applyMoves(ids, plan);
    assert.deepEqual(result, targetOrder(tabs));
});

test('the plan needs no more moves than there are tabs', () => {
    const tabs = shuffledWindow();
    assert.ok(movePlan(tabs).length <= tabs.length);
});

test('snapshot records order and pinned state by index', () => {
    const tabs = [
        tab(2, 1, 'https://b.example/', { pinned: true }),
        tab(1, 0, 'https://a.example/'),
    ];
    const snap = snapshot(tabs);
    assert.equal(snap.windowId, 1);
    assert.deepEqual(snap.order, [1, 2]);
    assert.equal(snap.pinned.get(2), true);
    assert.equal(snap.pinned.get(1), false);
});

test('restorePlan puts the snapshot order back from any arrangement', () => {
    const snap = { windowId: 1, order: [3, 1, 2], pinned: new Map() };
    const plan = restorePlan(snap);

    /* Restoring from [1, 2, 3]. */
    assert.deepEqual(applyMoves([1, 2, 3], plan), [3, 1, 2]);
    /* And from a scrambled state. */
    assert.deepEqual(applyMoves([2, 3, 1], plan), [3, 1, 2]);
});

test('restorePlan moves run in descending index order', () => {
    const plan = restorePlan({ windowId: 1, order: [1, 2, 3], pinned: new Map() });
    assert.deepEqual(plan.map(m => m.index), [2, 1, 0]);
});

test('sorting then restoring returns the original order', () => {
    const tabs = shuffledWindow();
    const snap = snapshot(tabs);
    const before = snap.order;

    /* Sort. */
    const sorted = applyMoves(before, movePlan(tabs));

    /* Restore. */
    const restored = applyMoves(sorted, restorePlan(snap));
    assert.deepEqual(restored, before);
});
