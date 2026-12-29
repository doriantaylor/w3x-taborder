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

export const ROOT_ID = 'ttnw';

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
 * @param {object[]} records index records, all windows
 * @param {(record: object) => boolean} matches
 * @param {number} windowId the window being described
 * @returns {{ mine: object[], other: object[] }}
 */
function partition (records, matches, windowId) {
    const mine = [];
    const other = [];
    for (const record of records) {
        if (!matches(record)) continue;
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
    const recycle = mine.length === windowIds.length &&
        mine.every(tab => windowIds.includes(tab.id));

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
    const windowIds = windowTabs.map(tab => tab.id);
    const pinnedOk = record => includePinned || !record.pinned;

    const items = [];
    const masks = index.lookup(active);

    masks.forEach((mask, i) => {
        const { mine, other } = partition(mask.tabs, pinnedOk, windowId);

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
 * Flatten a menu description into creation order, parents first.
 * @param {object[]} items
 * @returns {object[]}
 */
export function flatten (items) {
    const out = [];
    for (const item of items) {
        out.push(item);
        if (item.children) out.push(...flatten(item.children));
    }
    return out;
}
