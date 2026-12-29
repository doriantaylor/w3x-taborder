/* Sorting, the move plan that realizes a sort, and the undo snapshot.
 *
 * Everything here is pure: no browser API calls, so it is all
 * directly testable with node:test.
 *
 * The move plan exists because `tabs.move` cannot be handed an array
 * of ids on Chrome (Chromium 336984026: the array form interleaves
 * incorrectly) and does not silently do the right thing across a
 * pinned/unpinned boundary either. So a sort becomes a sequence of
 * single-tab moves, descending by target index.
 *
 * Descending is what makes a chain of single moves correct. Walking
 * target slots from the end: every slot above the current one already
 * holds its final tab, so the tab that belongs in slot `i` can only
 * be at position `i` or below it. Moving a tab up from `j <= i` to
 * `i` shifts only the still-unfixed range `[j, i - 1]`, leaving the
 * settled tail alone.
 */

import { compareURIs } from './uri.js';

/**
 * The URL a tab sorts by. A tab that has not committed a URL yet
 * (a fresh about:newtab, say) is treated as about:blank so the
 * comparator never sees an empty string.
 * @param {object} tab
 * @returns {string}
 */
function sortUrl (tab) {
    return typeof tab.url === 'string' && tab.url !== ''
        ? tab.url
        : 'about:blank';
}

/**
 * The window order comparator: pinned tabs first, then URI order,
 * then most-recently-accessed first as the tiebreak.
 * @param {object} a
 * @param {object} b
 * @returns {number}
 */
export function compareTabs (a, b) {
    /* Pinned tabs always come before unpinned tabs. */
    const cmp = (a.pinned ? 0 : 1) - (b.pinned ? 0 : 1);
    if (cmp !== 0) return cmp;

    const uri = compareURIs(sortUrl(a), sortUrl(b));
    if (uri !== 0) return uri;

    /* Deliberately reversed: the tab touched most recently wins. */
    return (b.lastAccessed || 0) - (a.lastAccessed || 0);
}

/**
 * Sort a copy of a window's tab list.
 * @param {object[]} tabs
 * @returns {object[]}
 */
export function sortTabs (tabs) {
    return [...tabs].sort(compareTabs);
}

/**
 * The number of leading slots pinned tabs occupy. Browsers keep pinned
 * tabs at the head of the strip, so the unpinned block starts here.
 * @param {object[]} tabs
 * @returns {number}
 */
function pinnedCount (tabs) {
    return tabs.filter(tab => tab.pinned).length;
}

/**
 * Plan the moves that turn the current window order into the sorted
 * order.
 *
 * With `includePinned` false, pinned tabs are left exactly where they
 * are and the unpinned tabs are packed into the block that follows
 * them. That block begins at the pinned count, so target indices are
 * computed there rather than from zero — which is what keeps the old
 * absolute-index code from double-counting the pinned slots.
 *
 * @param {object[]} tabs the window's tabs, in current order
 * @param {{ includePinned?: boolean }} [options]
 * @returns {{ id: number, index: number, from: number }[]} moves, in
 *     descending target-index order
 */
export function movePlan (tabs, options = {}) {
    const includePinned = Boolean(options.includePinned);
    const firstMovable = includePinned ? 0 : pinnedCount(tabs);

    const movable = includePinned
        ? [...tabs]
        : tabs.filter(tab => !tab.pinned);

    const ordered = [...movable].sort(compareTabs);

    /* Simulate the strip as an id array, so each step can ask where
     * the tab it needs for slot i currently sits. */
    const slots = new Array(tabs.length);
    for (const tab of tabs) slots[tab.index] = tab.id;

    const moves = [];
    for (let i = tabs.length - 1; i >= firstMovable; i--) {
        const wanted = ordered[i - firstMovable].id;
        const at = slots.indexOf(wanted);

        if (at === i) continue;

        moves.push({ id: wanted, index: i, from: at });

        /* Splice the simulated strip exactly the way the browser
         * will: remove at `at`, insert at `i`. */
        slots.splice(at, 1);
        slots.splice(i, 0, wanted);
    }

    return moves;
}

/**
 * The order a window's tabs should end up in, as tab ids.
 * @param {object[]} tabs
 * @param {{ includePinned?: boolean }} [options]
 * @returns {number[]}
 */
export function targetOrder (tabs, options = {}) {
    if (options.includePinned) return sortTabs(tabs).map(tab => tab.id);

    const pinned = tabs.filter(tab => tab.pinned)
        .sort((a, b) => a.index - b.index);
    const rest = tabs.filter(tab => !tab.pinned).sort(compareTabs);
    return [...pinned, ...rest].map(tab => tab.id);
}

/**
 * Apply a plan to an id array, mirroring `tabs.move` semantics, so
 * plans can be checked without a browser.
 * @param {number[]} ids
 * @param {{ id: number, index: number }[]} moves
 * @returns {number[]} the resulting order
 */
export function applyMoves (ids, moves) {
    const out = [...ids];
    for (const move of moves) {
        const at = out.indexOf(move.id);
        if (at < 0) continue;
        out.splice(at, 1);
        out.splice(move.index, 0, move.id);
    }
    return out;
}

/**
 * Capture the pre-sort state of a window for undo.
 * @param {object[]} tabs
 * @returns {{ windowId: number, order: number[], pinned: Map<number, boolean> }}
 */
export function snapshot (tabs) {
    const byIndex = [...tabs].sort((a, b) => a.index - b.index);
    return {
        windowId: byIndex.length > 0 ? byIndex[0].windowId : null,
        order: byIndex.map(tab => tab.id),
        pinned: new Map(byIndex.map(tab => [tab.id, Boolean(tab.pinned)])),
    };
}

/**
 * Plan the moves that restore a snapshot's order.
 *
 * No current state is consulted: walking every slot from the end and
 * moving the snapshot's tab for that slot into place yields the
 * snapshot order from any starting arrangement.
 *
 * @param {{ order: number[] }} snap
 * @returns {{ id: number, index: number }[]} descending moves
 */
export function restorePlan (snap) {
    const moves = [];
    for (let i = snap.order.length - 1; i >= 0; i--) {
        moves.push({ id: snap.order[i], index: i });
    }
    return moves;
}
