/* Orchestrators.
 *
 * Every function here takes its browser API as an injected adapter,
 * so `node:test` can drive them with fakes and `background.js` can
 * hand in the real thing. Nothing in this module touches a global.
 *
 * The adapters are deliberately narrow: only the calls the extension
 * actually makes are required. That keeps the fakes small and makes
 * an accidental extra call — a stray `tabs.reload`, say — a visible
 * test failure rather than a silent side effect.
 */

import { movePlan, compareTabs } from './sort.js';

/**
 * Order one window's tabs by domain.
 * @param {object} deps
 * @param {{ query: Function, move: Function }} deps.tabs
 * @param {{ includePinned: boolean }} deps.prefs
 * @param {number} windowId
 * @returns {Promise<{ moves: object[], tabs: object[] }>}
 */
export async function sortWindow ({ tabs, prefs }, windowId) {
    const current = await tabs.query({ windowId });

    const plan = movePlan(current, { includePinned: prefs.includePinned });
    for (const move of plan) {
        await tabs.move(move.id, { windowId, index: move.index });
    }

    return { moves: plan, tabs: current };
}

/**
 * Move a set of tabs into one window.
 *
 * When `recycle` is false, a new window is created around the first
 * tab and the rest are appended to it. There is deliberately no
 * reload anywhere in this path: the old build reloaded the seed tab
 * before creating the window, which is what made grouping appear to
 * discard page state (#2).
 *
 * Pin state does not survive a cross-window move — pinning a tab is
 * per-window in both engines (Firefox bug 1505014, Chromium
 * 380088806) — so pinned tabs are re-pinned after they land. That
 * only matters when the user has asked for pinned tabs to participate,
 * which is the caller's decision, not this function's.
 *
 * @param {object} deps
 * @param {{
 *   query: Function, move: Function, update: Function
 * }} deps.tabs
 * @param {{ create: Function }} deps.windows the windows namespace
 * @param {object[]} targets tabs to place, in intended order
 * @param {boolean} recycle whether to keep the existing window
 * @param {boolean} [includePinned] whether pinned tabs travel and
 *     must therefore be re-pinned
 * @returns {Promise<{ windowId: number|null, placed: number[] }>}
 */
export async function groupToWindow (
    { tabs, windows }, targets, recycle, includePinned = false) {
    if (targets.length === 0) return { windowId: null, placed: [] };

    const ordered = [...targets].sort(compareTabs);
    const seed = ordered[0];

    let windowId;
    if (recycle) {
        windowId = seed.windowId;
    }
    else {
        const created = await windows.create({ tabId: seed.id });
        windowId = created.id;
    }

    /* Everything after the seed. The seed is already in place:
     * either it is the new window's first tab, or the window is being
     * reused and its existing order stands. */
    const rest = ordered.slice(1);

    const existing = await tabs.query({ windowId });
    let next = existing.reduce(
        (max, tab) => Math.max(max, tab.index), -1) + 1;

    const placed = [seed.id];
    for (const tab of rest) {
        await tabs.move(tab.id, { windowId, index: next });
        placed.push(tab.id);
        next += 1;
    }

    if (includePinned) {
        for (const tab of ordered) {
            if (!tab.pinned) continue;
            await tabs.update(tab.id, { pinned: true });
        }
    }

    return { windowId, placed };
}
