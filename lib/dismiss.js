/* Dismissing tabs into bookmark folders.
 *
 * "Dismissing" closes a set of tabs, having first filed them under a
 * mapped bookmark folder. The destructive half is why the order
 * matters: every tab is bookmarked before it is closed, so a failure
 * partway through loses no tab.
 *
 * Deduplication never uses `bookmarks.search`. That API cannot be
 * scoped to a folder, and its URL matching differs between engines, so
 * it would both miss duplicates and invent them. Instead the target
 * folder's children are read once, normalized into a set, and each
 * candidate URL is tested against it — and against the URLs already
 * created in this batch, so a window full of the same page yields one
 * bookmark rather than twenty.
 *
 * Everything takes an injected `{ bookmarks, tabs }`, so the tests in
 * test/dismiss.test.js run against fakes.
 */

import { normalizeUrl } from './uri.js';
import { hostMatches } from './domain-index.js';

/**
 * The hostname of a URL, or null when it cannot be parsed.
 * @param {string} url
 * @returns {string|null}
 */
export function hostnameOf (url) {
    try {
        return new URL(url).hostname;
    }
    catch {
        return null;
    }
}

/**
 * Whether a tab's URL is covered by a mapping key such as
 * `example.com`. The key matches the host exactly or as a dot-suffix,
 * after `www`-stripping, so it covers the whole registrable domain
 * without catching lookalikes.
 * @param {string} url
 * @param {string} key
 * @returns {boolean}
 */
export function covers (url, key) {
    const host = hostnameOf(url);
    if (host === null) return false;
    return hostMatches(host, key);
}

/**
 * The mapping keys that cover a tab, longest first. Longest first
 * means a `sub.example.com` mapping wins over a broader
 * `example.com` one without any separate precedence rule.
 * @param {Record<string, string>} map
 * @param {string} url
 * @returns {string[]}
 */
export function matchingDomains (map, url) {
    return Object.keys(map)
        .filter(key => covers(url, key))
        .sort((a, b) => b.length - a.length);
}

/**
 * The URLs already filed in a folder, normalized.
 *
 * `bookmarks.getChildren` is used rather than the tree because a
 * folder's direct children are exactly the candidates a new bookmark
 * would duplicate; subfolder contents are deliberately not counted,
 * since filing the same URL one level down is a different decision.
 *
 * @param {{ getChildren: Function }} bookmarks
 * @param {string} folderId
 * @returns {Promise<Set<string>>}
 */
export async function folderUrlSet (bookmarks, folderId) {
    const children = await bookmarks.getChildren(folderId);
    const out = new Set();
    for (const node of children) {
        /* Only bookmarks carry a url; subfolders carry children. */
        if (typeof node.url === 'string') out.add(normalizeUrl(node.url));
    }
    return out;
}

/**
 * Resolve a mapping to its folder titles, reporting folders that have
 * vanished rather than recreating them.
 * @param {{ get: Function }} bookmarks
 * @param {Record<string, string>} map domain -> folder id
 * @returns {Promise<Record<string, { folderId: string, title: string|null }>>}
 */
export async function resolveMap (bookmarks, map) {
    const out = {};
    for (const [domain, folderId] of Object.entries(map)) {
        let title = null;
        try {
            const [node] = await bookmarks.get(folderId);
            if (node && typeof node.title === 'string') title = node.title;
        }
        catch {
            /* Vanished. Skipped by the menu, shown as [missing] in the
             * control panel; never silently created. */
            console.warn(`dismiss: mapped folder ${folderId} for ` +
                `${domain} no longer exists`);
        }
        out[domain] = { folderId, title };
    }
    return out;
}

/**
 * Bookmark a set of tabs into one folder, then close them.
 *
 * @param {object} deps
 * @param {{ getChildren: Function, create: Function }} deps.bookmarks
 * @param {{ remove: Function }} deps.tabs
 * @param {string} folderId
 * @param {object[]} filing the tabs to bookmark and close
 * @returns {Promise<{ created: string[], skipped: number, closed: number[] }>}
 */
export async function dismissInto ({ bookmarks, tabs }, folderId, filing) {
    const known = await folderUrlSet(bookmarks, folderId);
    const created = [];
    const closed = [];
    let skipped = 0;

    for (const tab of filing) {
        if (typeof tab.url !== 'string' || tab.url === '') {
            /* Nothing to file, but the user asked for it gone. */
            skipped += 1;
            await tabs.remove(tab.id);
            closed.push(tab.id);
            continue;
        }

        const key = normalizeUrl(tab.url);

        if (known.has(key)) {
            skipped += 1;
        }
        else {
            await bookmarks.create({
                parentId: folderId,
                title: tab.title || tab.url,
                url: tab.url,
            });
            /* Remember it immediately, so a second tab of the same URL
             * in this batch is deduplicated too. */
            known.add(key);
            created.push(key);
        }

        /* Bookmark first, close second: a failure above leaves the tab
         * open rather than losing it. */
        await tabs.remove(tab.id);
        closed.push(tab.id);
    }

    return { created, skipped, closed };
}

/**
 * Whether a bookmark tree node is a folder.
 *
 * Firefox gives nodes a `type` of `folder` or `bookmark`; Chrome does
 * not, so the portable test is the absence of a `url`. Bookmarks always
 * have one and folders never do, in both engines.
 * @param {object} node
 * @returns {boolean}
 */
export function isFolder (node) {
    if (!node) return false;
    if (typeof node.url === 'string') return false;
    if (node.type !== undefined) return node.type === 'folder';
    return true;
}

/**
 * Flatten a bookmark tree into folder options, depth-first, parents
 * before their children.
 *
 * The recursive walk has to sequence its awaits: the old prefs.js stub
 * awaited inside `forEach`, which never awaits anything, so every walk
 * appended its options after the function had already returned and the
 * list came out empty. An explicit stack avoids the trap entirely.
 *
 * @param {object[]} tree the result of `bookmarks.getTree()`
 * @returns {{ id: string, title: string, depth: number }[]}
 */
export function flattenFolders (tree) {
    const out = [];
    const stack = [...tree].reverse().map(node => ({ node, depth: 0 }));

    while (stack.length > 0) {
        const { node, depth } = stack.pop();
        if (!isFolder(node)) continue;

        /* The synthetic root has no title; label it rather than
         * leaving an unnamed row in the list. */
        out.push({
            id: node.id,
            title: node.title === '' ? '[Root]' : node.title,
            depth,
        });

        const children = node.children || [];
        for (let i = children.length - 1; i >= 0; i--) {
            stack.push({ node: children[i], depth: depth + 1 });
        }
    }

    return out;
}

/**
 * Dismiss every tab in a window whose URL is covered by the mapping's
 * key for the folder it is filed under.
 *
 * @param {object} deps
 * @param {{ getChildren: Function, create: Function, get: Function }} deps.bookmarks
 * @param {{ remove: Function }} deps.tabs
 * @param {Record<string, string>} map domain -> folder id
 * @param {object[]} windowTabs
 * @returns {Promise<{ byDomain: Record<string, object[]>, closed: number[] }>}
 */
export async function sweep ({ bookmarks, tabs }, map, windowTabs) {
    /* Group the window's tabs by the most specific mapping that
     * covers each one. A tab covered by no mapping is left alone;
     * sweeping is not a licence to close everything. */
    const groups = new Map();

    for (const tab of windowTabs) {
        const [domain] = matchingDomains(map, tab.url);
        if (domain === undefined) continue;
        if (!groups.has(domain)) groups.set(domain, []);
        groups.get(domain).push(tab);
    }

    const byDomain = {};
    const closed = [];

    for (const [domain, covered] of groups) {
        const folderId = map[domain];
        const result = await dismissInto(
            { bookmarks, tabs }, folderId, covered);
        byDomain[domain] = covered;
        closed.push(...result.closed);
    }

    return { byDomain, closed };
}
