/* Background entry point.
 *
 * Runs as a Chrome MV3 service worker and as a Firefox MV3 event page
 * from this same file: the manifest declares both `service_worker`
 * and `scripts`, and each engine ignores the key it does not use.
 *
 * Both engines return promises from these APIs when no callback is
 * passed, so nothing here sniffs function arity. That deliberate
 * absence is the fix for #15: the old `tabs.move.length == 1` check
 * mis-detected on some builds and broke at large tab counts.
 */

import { DomainIndex } from './lib/domain-index.js';
import { UndoState, sortWindow, undoSorted, groupToWindow } from './lib/actions.js';
import { dismissInto, sweep, resolveMap } from './lib/dismiss.js';
import {
    ROOT_ID, UNDO_ID, DISMISS_ROOT_ID, DISMISS_SWEEP_ID,
    groupSubmenus, dismissSubmenus, menuContexts,
} from './lib/menus.js';

const api = typeof browser !== 'undefined' ? browser : chrome;

const DEFAULTS = {
    'context-menu': true,
    'pinned-tabs': false,
};

/**
 * Read preferences, applying defaults for anything unset. The old
 * build defaulted the storage key to false but the sort path fell
 * back to true; this is now the one source of truth.
 * @returns {Promise<{ includePinned: boolean, contextMenu: boolean }>}
 */
async function prefs () {
    const stored = await api.storage.sync.get(Object.keys(DEFAULTS));
    const get = key => (key in stored ? stored[key] : DEFAULTS[key]);
    return {
        includePinned: get('pinned-tabs') === true,
        contextMenu: get('context-menu') !== false,
    };
}

/* The live index. Module scope, so it survives between events for as
 * long as the background worker lives. */
const index = new DomainIndex();

/* The one-shot undo. Also module scope, and also lost when the worker
 * does: after a restart no undo is offered, and the menu item is
 * correctly disabled. */
const undo = new UndoState();

/* Menu items this worker created, so a rebuild knows what to remove. */
const created = new Set();

/* What each dynamic menu item means. Rebuilt with the menu; handlers
 * re-derive the tab list before acting rather than trusting this. */
let handlers = new Map();

let rebuildTimer = null;
const REBUILD_DELAY = 250;

/**
 * Log a failure rather than letting it become an unhandled rejection,
 * which in a service worker is invisible.
 * @param {*} error
 */
function report (error) {
    console.error(error);
}

/**
 * Rebuild the index from every tab in every window.
 * @returns {Promise<void>}
 */
async function rebuildIndex () {
    index.rebuild(await api.tabs.query({}));
}

/**
 * Rebuild the menu once index churn settles.
 */
function scheduleRebuild () {
    if (rebuildTimer !== null) clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(() => {
        rebuildTimer = null;
        requestRebuild();
    }, REBUILD_DELAY);
}

/**
 * Create a context menu item, tolerating a duplicate id left behind
 * by a previous service-worker incarnation.
 * @param {object} spec
 * @returns {Promise<void>}
 */
function createMenu (spec) {
    return new Promise(resolve => {
        api.contextMenus.create(spec, () => {
            void api.runtime.lastError;
            resolve();
        });
    });
}

/**
 * Update a context menu item, tolerating its absence.
 * @param {string} id
 * @param {object} changes
 * @returns {Promise<void>}
 */
function updateMenu (id, changes) {
    return new Promise(resolve => {
        api.contextMenus.update(id, changes, () => {
            void api.runtime.lastError;
            resolve();
        });
    });
}

/**
 * Remove a context menu item, tolerating its absence. Chrome persists
 * menu items across service-worker restarts, so a stale id is
 * expected rather than exceptional.
 * @param {string} id
 * @returns {Promise<void>}
 */
function removeMenu (id) {
    return new Promise(resolve => {
        api.contextMenus.remove(id, () => {
            void api.runtime.lastError;
            resolve();
        });
    });
}

/**
 * The static skeleton. Recreated on install *and* on startup, because
 * Firefox loses install-created menus across a disable/reenable.
 * @returns {Promise<void>}
 */
async function createSkeleton () {
    const contexts = menuContexts(api.contextMenus);

    await removeMenu(ROOT_ID);
    await createMenu({
        id: ROOT_ID,
        title: 'Group Tabs to Window',
        contexts,
        enabled: false,
    });

    await removeMenu(UNDO_ID);
    await createMenu({
        id: UNDO_ID,
        title: 'Undo Last Sort',
        contexts,
        enabled: false,
    });

    await removeMenu(DISMISS_ROOT_ID);
    await createMenu({
        id: DISMISS_ROOT_ID,
        title: 'Dismiss Tabs to Bookmarks',
        contexts,
        enabled: false,
    });
}

/**
 * Remove the dynamic items recorded from the last rebuild.
 * @returns {Promise<void>}
 */
async function clearDynamic () {
    for (const id of created) await removeMenu(id);
    created.clear();
    handlers = new Map();
}

/**
 * Create one menu description and its children.
 * @param {object} item
 * @param {string[]} contexts
 * @returns {Promise<void>}
 */
async function createItem (item, contexts) {
    await createMenu({
        id: item.id,
        title: item.title,
        parentId: item.parentId,
        contexts,
        enabled: item.enabled !== false,
    });
    created.add(item.id);
    handlers.set(item.id, item);

    if (item.children) {
        for (const child of item.children) await createItem(child, contexts);
    }
}

/* The menu rebuild is not re-entrant: `created` and `handlers` are
 * replaced wholesale partway through it, so two overlapping runs would
 * interleave their removals and creations and leave the record of what
 * exists disagreeing with what actually does. Every trigger — tab
 * activation, index churn, a storage change, a click — funnels through
 * this chain. */
let menuQueue = Promise.resolve();

/**
 * Queue a menu rebuild behind any that is already running.
 * @returns {Promise<void>}
 */
function requestRebuild () {
    menuQueue = menuQueue.then(() => rebuildMenu()).catch(report);
    return menuQueue;
}

/**
 * Rebuild the dynamic parts of the menu for the active tab.
 * @returns {Promise<void>}
 */
async function rebuildMenu () {
    const state = await prefs();
    const contexts = menuContexts(api.contextMenus);

    await clearDynamic();
    await updateMenu(ROOT_ID, { enabled: false });
    await updateMenu(UNDO_ID, { enabled: undo.available });

    if (!state.contextMenu) return;

    const [active] = await api.tabs.query({
        active: true, lastFocusedWindow: true });
    if (!active) return;

    const windowTabs = await api.tabs.query({ windowId: active.windowId });

    const group = groupSubmenus({
        index,
        active,
        windowTabs,
        includePinned: state.includePinned,
    });

    await updateMenu(ROOT_ID, { enabled: group.enabled });

    for (const item of group.items) await createItem(item, contexts);

    const dismiss = await buildDismiss(active, windowTabs);
    await updateMenu(DISMISS_ROOT_ID, { enabled: dismiss.enabled });

    for (const item of dismiss.items) await createItem(item, contexts);
}

/**
 * Gather what the dismiss subtree needs: the stored mapping, whether
 * bookmarks access has been granted, and the mapped folders that still
 * exist.
 * @param {object} active
 * @param {object[]} windowTabs
 * @returns {Promise<{ enabled: boolean, items: object[],
 *     needsPermission: boolean }>}
 */
async function buildDismiss (active, windowTabs) {
    const permitted = await api.permissions.contains({
        permissions: ['bookmarks'] });

    const stored = await api.storage.sync.get('dismiss-map');
    const map = stored['dismiss-map'] || {};

    /* Without permission there is nothing to resolve, and asking
     * would be a needless failure. */
    const resolved = permitted ? await resolveMap(api.bookmarks, map) : {};

    return dismissSubmenus({
        active, windowTabs, map: resolved, permitted });
}

/* ------------------------------------------------------------------
 * Events
 * ------------------------------------------------------------------ */

async function onInstalled () {
    await api.storage.sync.set(DEFAULTS);
    await createSkeleton();
    await rebuildIndex();
    await requestRebuild();
}

async function onStartup () {
    await createSkeleton();
    await rebuildIndex();
    await requestRebuild();
}

api.runtime.onInstalled.addListener(() => onInstalled().catch(report));
api.runtime.onStartup.addListener(() => onStartup().catch(report));

api.action.onClicked.addListener(tab => {
    prefs()
        .then(state => sortWindow(
            { tabs: api.tabs, prefs: state, undo }, tab.windowId))
        .then(scheduleRebuild)
        .catch(report);
});

api.tabs.onCreated.addListener(tab => {
    index.ingest(tab);
    undo.invalidate();
    scheduleRebuild();
});

api.tabs.onRemoved.addListener(tabId => {
    index.forget(tabId);
    undo.invalidate();
    scheduleRebuild();
});

api.tabs.onUpdated.addListener((tabId, info, tab) => {
    /* Both engines hand over a full tab here, but a partial payload
     * would be indistinguishable from a tab that lost its URL, and
     * evicting a live tab from the index on a title change is not a
     * failure worth risking. Absent URL: re-read the tab, and only then
     * schedule the rebuild, so the menu is not rebuilt against the stale
     * record. */
    if (tab && typeof tab.url === 'string') {
        index.ingest(tab);
        scheduleRebuild();
    }
    else if (tab && tab.url === undefined) {
        api.tabs.get(tabId)
            .then(full => {
                index.ingest(full);
                scheduleRebuild();
            })
            .catch(report);
    }
    else {
        index.forget(tabId);
        scheduleRebuild();
    }
});

api.tabs.onAttached.addListener(() => {
    undo.invalidate();
    rebuildIndex().then(scheduleRebuild).catch(report);
});

api.tabs.onDetached.addListener(() => {
    undo.invalidate();
    rebuildIndex().then(scheduleRebuild).catch(report);
});

api.tabs.onReplaced.addListener((added, removed) => {
    /* A prerendered page being swapped in arrives as a new tab id with
     * no other event, so the replacement has to be indexed explicitly;
     * forgetting only the old id would leave the new one unknown until
     * something unrelated touched it. */
    index.forget(removed);
    api.tabs.get(added).then(tab => index.ingest(tab)).catch(report);
    undo.invalidate();
    scheduleRebuild();
});

api.tabs.onMoved.addListener(() => {
    /* The sort's own moves happen inside the guard and leave the
     * snapshot alone; anything else invalidates it and disables the
     * undo item. */
    if (undo.invalidate()) updateMenu(UNDO_ID, { enabled: false }).catch(report);
    scheduleRebuild();
});

api.tabs.onActivated.addListener(() => {
    requestRebuild();
});

api.windows.onCreated.addListener(() => {
    rebuildIndex().then(scheduleRebuild).catch(report);
});

api.storage.onChanged.addListener(() => {
    requestRebuild();
});

api.contextMenus.onClicked.addListener((info, tab) => {
    onClick(info, tab).catch(report);
});

/**
 * Dispatch a menu click.
 * @param {object} info
 * @param {object} tab the tab the menu was invoked on
 * @returns {Promise<void>}
 */
async function onClick (info, tab) {
    if (info.menuItemId === ROOT_ID) {
        await requestRebuild();
        return;
    }

    if (info.menuItemId === UNDO_ID) {
        await undoSorted({ tabs: api.tabs, undo });
        await requestRebuild();
        return;
    }

    if (info.menuItemId === DISMISS_ROOT_ID) {
        /* Pressing the root is how a user discovers the feature before
         * granting the permission, so send them somewhere they can grant
         * it. Once it is granted the root is just a label, and clicking a
         * label should do nothing rather than throw the settings page in
         * someone's face. */
        const granted = await api.permissions.contains({
            permissions: ['bookmarks'] });
        if (!granted) await api.runtime.openOptionsPage();
        return;
    }

    if (info.menuItemId === DISMISS_SWEEP_ID) {
        await runSweep(tab);
        return;
    }

    const item = handlers.get(info.menuItemId);
    if (!item) return;

    if (item.domain !== undefined && item.folderId !== undefined) {
        await dismissInto(
            { bookmarks: api.bookmarks, tabs: api.tabs },
            item.folderId,
            item.tabs);
        await requestRebuild();
        return;
    }

    const context = tab || (await api.tabs.query({
        active: true, lastFocusedWindow: true }))[0];

    /* Re-derive from the live index, so a stale menu cannot act on
     * tabs that have since closed or moved windows. */
    const live = item.tabs.filter(candidate => index.get(candidate.id));

    const state = await prefs();
    await groupToWindow(
        { tabs: api.tabs, windows: api.windows },
        live,
        item.recycle === true,
        state.includePinned);

    if (context) await requestRebuild();
}

/* Warm the index on boot, so an event page that woke for a reason
 * other than a tab event still has one. */
rebuildIndex().then(() => requestRebuild()).catch(report);

/**
 * Sweep every mapped tab in the window the menu was invoked on.
 *
 * The mapping is re-read here rather than taken from the menu, and the
 * window's tabs are re-queried, so a sweep acts on the window as it is
 * now.
 * @param {object} [tab] the tab the menu was invoked on
 * @returns {Promise<void>}
 */
async function runSweep (tab) {
    const [active] = await api.tabs.query({
        active: true, lastFocusedWindow: true });
    const windowId = tab ? tab.windowId : active && active.windowId;
    if (windowId === undefined) return;

    const stored = await api.storage.sync.get('dismiss-map');
    const map = stored['dismiss-map'] || {};
    if (Object.keys(map).length === 0) return;

    const windowTabs = await api.tabs.query({ windowId });

    /* Drop mappings whose folder has gone, so a sweep never attempts
     * to file into a folder that no longer exists. */
    const resolved = await resolveMap(api.bookmarks, map);
    const live = {};
    for (const [domain, target] of Object.entries(resolved)) {
        if (target.title !== null) live[domain] = target.folderId;
    }

    await sweep({ bookmarks: api.bookmarks, tabs: api.tabs }, live,
        windowTabs);

    await requestRebuild();
}
