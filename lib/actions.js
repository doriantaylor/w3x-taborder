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

import { movePlan, compareTabs, snapshot, restorePlan } from './sort.js';

/**
 * The one-shot undo state.
 *
 * A snapshot is captured before each sort and consumed by the
 * restore. While the extension is executing its own moves it holds
 * the apply guard, so the tab-moved events those moves raise do not
 * invalidate the snapshot that describes the state they move away
 * from.
 *
 * The exemption is coarse on purpose: a user dragging a tab during
 * the brief window in which the extension is moving tabs is also
 * exempted. Keeping it coarse keeps the guard a single boolean, and
 * the alternative — tagging each tab-moved event with an expected
 * move — buys nothing a one-shot undo needs.
 */
export class UndoState {
    #snapshot = null;
    #applying = false;

    /**
     * Record the pre-sort order.
     * @param {object[]} tabs a window's tabs
     */
    capture (tabs) {
        this.#snapshot = snapshot(tabs);
    }

    /**
     * Take the snapshot, leaving the undo state empty.
     * @returns {object|null}
     */
    consume () {
        const snap = this.#snapshot;
        this.#snapshot = null;
        return snap;
    }

    /** Enter the guarded window. */
    beginApply () {
        this.#applying = true;
    }

    /** Leave the guarded window. */
    endApply () {
        this.#applying = false;
    }

    /**
     * Drop the snapshot after a structural change the extension did
     * not make. Events raised inside the guarded window are ignored.
     * @returns {boolean} whether anything was dropped
     */
    invalidate () {
        if (this.#applying) return false;
        if (this.#snapshot === null) return false;
        this.#snapshot = null;
        return true;
    }

    /** @returns {boolean} whether an undo is currently offered */
    get available () {
        return this.#snapshot !== null;
    }

    /** @returns {boolean} whether a guarded apply is in progress */
    get applying () {
        return this.#applying;
    }
}

/**
 * Run a list of moves under the undo guard.
 * @param {{ move: (id: number, spec: object) => Promise<*> }} tabs
 * @param {{ id: number, index: number }[]} moves
 * @param {number} windowId
 * @param {UndoState} [undo]
 * @returns {Promise<void>}
 */
async function runMoves (tabs, moves, windowId, undo) {
    /* An already-guarded apply keeps the guard the outer call set. */
    if (undo === undefined || undo.applying) {
        for (const move of moves) {
            await tabs.move(move.id, { windowId, index: move.index });
        }
        return;
    }

    undo.beginApply();
    try {
        for (const move of moves) {
            await tabs.move(move.id, { windowId, index: move.index });
        }
    }
    finally {
        undo.endApply();
    }
}

/**
 * Order one window's tabs by domain, snapshotting first so the sort
 * can be undone.
 * @param {object} deps
 * @param {{ query: Function, move: Function }} deps.tabs
 * @param {{ includePinned: boolean }} deps.prefs
 * @param {UndoState} [deps.undo]
 * @param {number} windowId
 * @returns {Promise<{ moves: object[], tabs: object[] }>}
 */
export async function sortWindow ({ tabs, prefs, undo }, windowId) {
    const current = await tabs.query({ windowId });

    if (undo !== undefined) undo.capture(current);

    const plan = movePlan(current, { includePinned: prefs.includePinned });
    await runMoves(tabs, plan, windowId, undo);

    return { moves: plan, tabs: current };
}

/**
 * Restore the pre-sort order, consuming the snapshot.
 * @param {object} deps
 * @param {{ move: Function }} deps.tabs
 * @param {UndoState} deps.undo
 * @returns {Promise<boolean>} whether anything was restored
 */
export async function undoSorted ({ tabs, undo }) {
    const snap = undo.consume();
    if (snap === null) return false;

    await runMoves(tabs, restorePlan(snap), snap.windowId, undo);
    return true;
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
