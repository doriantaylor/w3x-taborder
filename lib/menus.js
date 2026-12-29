/* Context menu model.
 *
 * The menu is computed rather than queried at open time: Chrome has
 * no `onShown` event, so the skeleton is created once and the dynamic
 * submenus are rebuilt from the domain index whenever the active tab
 * or the index changes.
 *
 * This module builds a *description* of the menu rather than creating
 * items directly, so its shape can be tested without a browser. The
 * background script turns the description into API calls.
 */

import { compareTabs } from './sort.js';
import { hostMatches } from './domain-index.js';
import { hostnameOf } from './dismiss.js';

export const ROOT_ID = 'ttnw';
export const UNDO_ID = 'ttnw-undo';
export const DISMISS_ROOT_ID = 'dismiss';
export const DISMISS_SWEEP_ID = 'dismiss-sweep';
export const DISMISS_DOMAIN_PREFIX = 'dismiss-';

/**
 * Whether the browser supports the `tab` context type.
 *
 * Chrome added it in M150; passing `"tab"` in `contexts` on anything
 * older throws a TypeError and breaks menu creation outright. Both
 * engines expose the enum through `contextMenus.ContextType`, so its
 * presence is the feature test.
 *
 * @param {object} [contextMenus] the API namespace
 * @returns {boolean}
 */
export function supportsTabContext (contextMenus) {
    const types = contextMenus && contextMenus.ContextType;
    return Boolean(types && types.TAB);
}

/**
 * The contexts to create menu items in, degrading to the toolbar
 * button on browsers without the `tab` context.
 * @param {object} [contextMenus]
 * @returns {string[]}
 */
export function menuContexts (contextMenus) {
    if (supportsTabContext(contextMenus)) return ['tab', 'page'];
    /* Without `tab`, the action context is the remaining way to offer
     * the menu from a real right-click. */
    return ['action', 'page'];
}

/**
 * Split index records into tabs in the described window and tabs
 * elsewhere.
 *
 * Incognito and normal tabs cannot be moved between one another in
 * either engine, so a tab in the other profile is not a destination,
 * not a source, and does not count towards "is this mask already all
 * here". Filtering here rather than at click time keeps the counts in
 * the menu honest.
 *
 * @param {object[]} records index records, all windows
 * @param {(record: object) => boolean} matches
 * @param {number} windowId the window being described
 * @param {boolean} incognito the described window's profile
 * @returns {{ mine: object[], other: object[] }}
 */
function partition (records, matches, windowId, incognito) {
    const mine = [];
    const other = [];
    for (const record of records) {
        if (!matches(record)) continue;
        if (Boolean(record.incognito) !== incognito) continue;
        (record.windowId === windowId ? mine : other).push(record);
    }
    return { mine, other };
}

/**
 * Describe the submenu for one domain mask.
 *
 * The mask is offered only when there is something to do: either tabs
 * of this mask live in another window, or they do not already fill
 * this one. A mask whose tabs are all here already is a no-op and is
 * skipped, exactly as before.
 *
 * @param {object} options
 * @param {string} options.id menu item id
 * @param {string} options.mask the mask label, e.g. `*.dildo.biz`
 * @param {object[]} options.mine covered tabs in the current window
 * @param {object[]} options.other covered tabs in other windows
 * @param {number[]} options.windowIds every tab id in the current window
 * @returns {object|null} the description, or null to skip the mask
 */
export function groupMenu ({ id, mask, mine, other, windowIds }) {
    const all = [...mine, ...other].sort(compareTabs);

    /* Recycling means "this window already holds everything the mask
     * would bring" — every covered tab is here, so the only action left
     * is to reorder. `windowIds` is the whole window, pinned tabs
     * included, so `mine` covers it only when pinned tabs are counted.
     * Comparing against `all` rather than `windowIds` gets the pinned
     * case right: a window with a pinned tab of another domain, and one
     * unpinned tab matching the mask, is not recycled. */
    const covered = new Set(all.map(tab => tab.id));
    const recycle = mine.length === windowIds.length &&
        windowIds.every(id => covered.has(id));

    if (recycle && other.length === 0) return null;

    const variants = !recycle && other.length > 0;

    if (!variants) {
        return {
            id,
            parentId: ROOT_ID,
            title: `${mask} (${all.length})`,
            tabs: all,
            recycle,
        };
    }

    return {
        id,
        parentId: ROOT_ID,
        title: mask,
        children: [
            {
                id: `${id}-current`,
                parentId: id,
                title: `From This Window Only (${mine.length})`,
                tabs: [...mine].sort(compareTabs),
                recycle: false,
            },
            {
                id: `${id}-all`,
                parentId: id,
                title: `From All Windows (${all.length})`,
                tabs: all,
                recycle: false,
            },
        ],
    };
}

/**
 * Build the whole "Group Tabs to Window" subtree for the active tab.
 *
 * Note the semantics: masks come from the *active* tab, not from the
 * tab that was right-clicked. Firefox's old `onShown` path used the
 * clicked tab; without `onShown` there is no equivalent, so the menu
 * always describes the active tab's domain neighbourhood. The click
 * handler still acts on the clicked tab where the API supplies one.
 *
 * @param {object} options
 * @param {object} options.index a DomainIndex
 * @param {object} options.active the active tab
 * @param {object[]} options.windowTabs every tab in the active window
 * @param {boolean} options.includePinned whether pinned tabs count
 * @returns {{ enabled: boolean, items: object[] }}
 */
export function groupSubmenus ({ index, active, windowTabs, includePinned }) {
    if (!active || !active.url) return { enabled: false, items: [] };

    const windowId = active.windowId;
    const incognito = Boolean(active.incognito);

    /* Which tabs of this window are eligible to be moved at all. With
     * pinned tabs excluded they stay where they are, so recycling means
     * "every unpinned tab of this window is already covered", not
     * "every tab". Comparing against the whole window made recycling
     * impossible whenever any pinned tab existed, so every no-op mask
     * was offered as if it had something to do. */
    const eligible = windowTabs.filter(tab =>
        (includePinned || !tab.pinned) &&
        Boolean(tab.incognito) === incognito);
    const windowIds = eligible.map(tab => tab.id);

    const pinnedOk = record => includePinned || !record.pinned;

    const items = [];
    const masks = index.lookup(active);

    masks.forEach((mask, i) => {
        const { mine, other } = partition(
            mask.tabs, pinnedOk, windowId, incognito);

        const item = groupMenu({
            id: `${ROOT_ID}-${i + 1}`,
            mask: mask.mask,
            mine,
            other,
            windowIds,
        });

        if (item !== null) items.push(item);
    });

    return { enabled: items.length > 0, items };
}

/**
 * Describe the "Dismiss Tabs to Bookmarks" subtree.
 *
 * One item per mapped domain that has tabs in this window, plus a
 * sweep item when there is more than one such domain. Domains whose
 * folder has vanished are skipped here: the control panel is where a
 * missing folder is surfaced, because that is where the user can fix
 * it.
 *
 * When the bookmarks permission has not been granted the whole subtree
 * is disabled rather than absent, so the feature is discoverable and
 * the click handler can send the user to the options page to grant it.
 *
 * @param {object} options
 * @param {object} options.active the active tab
 * @param {object[]} options.windowTabs every tab in the active window
 * @param {Record<string, { folderId: string, title: string|null }>} options.map
 *     domain -> resolved folder
 * @param {boolean} options.permitted whether bookmarks access is granted
 * @returns {{ enabled: boolean, items: object[], needsPermission: boolean }}
 */
export function dismissSubmenus ({ active, windowTabs, map, permitted }) {
    if (!active || !active.url) {
        return { enabled: false, items: [], needsPermission: !permitted };
    }

    const items = [];

    for (const domain of Object.keys(map).sort()) {
        const target = map[domain];
        if (target.title === null) continue;

        const covered = windowTabs.filter(tab =>
            typeof tab.url === 'string' &&
            hostnameOf(tab.url) !== null &&
            hostMatches(hostnameOf(tab.url), domain));

        if (covered.length === 0) continue;

        items.push({
            id: `${DISMISS_DOMAIN_PREFIX}${domain}`,
            parentId: DISMISS_ROOT_ID,
            title: `${domain} \u2192 ${target.title} (${covered.length})`,
            domain,
            folderId: target.folderId,
            tabs: covered.map(tab => ({ id: tab.id, url: tab.url, title: tab.title })),
        });
    }

    if (items.length > 1) {
        const total = new Set(
            items.flatMap(item => item.tabs.map(tab => tab.id)));
        items.unshift({
            id: DISMISS_SWEEP_ID,
            parentId: DISMISS_ROOT_ID,
            title: `Sweep All Mapped Tabs (${total.size})`,
            sweep: true,
        });
    }

    return {
        enabled: permitted && items.length > 0,
        items,
        needsPermission: !permitted,
    };
}

