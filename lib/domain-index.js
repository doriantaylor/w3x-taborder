/* Domain index: scheme -> domain-label stack -> tab records.
 *
 * This replaces the old menus.onShown machinery. Firefox could
 * compute the context menu's contents at the moment it was opened,
 * but Chrome has no onShown event, so the same information has to be
 * maintained incrementally instead: every tab event updates the
 * index, and the menu is rebuilt from it.
 *
 * The index is keyed two levels deep. The outer key is a scheme root
 * ("http", "file", "about", ...), and the inner key is a domain-label
 * stack joined by dots, e.g.
 *
 *     biz
 *     biz.dildo
 *     biz.dildo.foobar
 *
 * stored in that reversed form so a domain's successively broader
 * masks are prefixes of one another and fall out as a substring
 * range. http and https share one root, matching the comparator in
 * lib/uri.js which folds them together; every other scheme gets its
 * own root so it can be offered separately.
 *
 * Records are plain objects: { id, windowId, index, pinned, url,
 * incognito, lastAccessed }. The index is a snapshot, not the
 * authority: click handlers re-derive live state from the tabs API
 * before acting.
 */

import { stripWww } from './uri.js';

/* Schemes that are grouped under a single root, because the
 * comparator treats them as the same thing. */
const FOLDED_SCHEMES = new Set(['http:', 'https:']);

/**
 * The index root for a URL, or null when the URL has no usable host
 * (about:, data:, blob: and the like still get a root, but they have
 * no domain stack and are offered per-scheme only).
 * @param {URL} url
 * @returns {string}
 */
export function schemeRoot (url) {
    const scheme = url.protocol.toLowerCase();
    return FOLDED_SCHEMES.has(scheme) ? 'http' : scheme.replace(/:$/, '');
}

/**
 * The domain-label stack for a URL in reversed order, or an empty
 * array when the URL has no hostname.
 * @param {URL} url
 * @returns {string[]}
 */
export function labelStack (url) {
    const host = stripWww(url.hostname);
    if (host === '') return [];
    return host.split('.').filter(label => label !== '').reverse();
}

/**
 * Build a tab record from a WebExtension tab object.
 * @param {object} tab
 * @returns {object|null} null when the tab has no URL
 */
export function recordOf (tab) {
    if (!tab || typeof tab.url !== 'string' || tab.url === '') return null;

    let url;
    try {
        url = new URL(tab.url);
    }
    catch {
        return null;
    }

    return {
        id: tab.id,
        windowId: tab.windowId,
        index: tab.index,
        pinned: Boolean(tab.pinned),
        incognito: Boolean(tab.incognito),
        lastAccessed: tab.lastAccessed || 0,
        url: tab.url,
        scheme: schemeRoot(url),
        labels: labelStack(url),
    };
}

/**
 * The masks a record belongs to, as reversed-label stacks, broadest
 * first. A host with no labels belongs to exactly one bucket: its
 * scheme root.
 * @param {string[]} labels reversed domain labels
 * @returns {string[][]}
 */
function maskStacks (labels) {
    if (labels.length === 0) return [[]];
    return labels.map((_, i) => labels.slice(0, i + 1));
}

/**
 * An index over tab records. Keys are `root/stack` strings, where
 * `stack` is a prefix of the reversed domain labels joined by dots. A
 * record sits in one bucket per successively broader mask, so the
 * bucket for `biz.dildo` holds every tab under `*.dildo.biz`.
 */
export class DomainIndex {
    #buckets = new Map();
    #byTabId = new Map();

    /**
     * Replace the whole index.
     * @param {object[]} tabs
     */
    rebuild (tabs) {
        this.#buckets.clear();
        this.#byTabId.clear();
        for (const tab of tabs) this.ingest(tab);
    }

    /**
     * Insert or replace one tab's contribution.
     * @param {object} tab
     */
    ingest (tab) {
        const record = recordOf(tab);
        if (record === null) {
            /* A tab that lost its URL (or never had one) contributes
             * nothing, but any record it had before must go. */
            if (tab && tab.id !== undefined) this.forget(tab.id);
            return;
        }

        this.forget(record.id);
        this.#byTabId.set(record.id, record);

        for (const stack of maskStacks(record.labels)) {
            const key = `${record.scheme}/${stack.join('.')}`;
            let bucket = this.#buckets.get(key);
            if (!bucket) {
                bucket = new Set();
                this.#buckets.set(key, bucket);
            }
            bucket.add(record);
        }
    }

    /**
     * Remove a tab's contribution. Safe for unknown ids.
     * @param {number} tabId
     */
    forget (tabId) {
        const record = this.#byTabId.get(tabId);
        if (!record) return;

        for (const stack of maskStacks(record.labels)) {
            const key = `${record.scheme}/${stack.join('.')}`;
            const bucket = this.#buckets.get(key);
            if (!bucket) continue;
            bucket.delete(record);
            if (bucket.size === 0) this.#buckets.delete(key);
        }

        this.#byTabId.delete(tabId);
    }

    /**
     * The record for one tab, or undefined.
     * @param {number} tabId
     * @returns {object|undefined}
     */
    get (tabId) {
        return this.#byTabId.get(tabId);
    }

    /**
     * The bucket for a scheme root and a mask, as an array.
     * @param {string} root
     * @param {string} stack
     * @returns {object[]}
     */
    bucket (root, stack) {
        const set = this.#buckets.get(`${root}/${stack}`);
        return set ? [...set] : [];
    }

    /**
     * Every domain-level mask for a tab, narrowest first (most
     * specific domain first, which is the order the context menu
     * offers them in), each with the tabs it covers. The tab's own
     * bucket is always present.
     * @param {object} tab
     * @returns {{ root: string, mask: string, stack: string, tabs: object[] }[]}
     */
    lookup (tab) {
        const record = recordOf(tab);
        if (record === null) return [];

        return maskStacks(record.labels).reverse().map(stack => ({
            root: record.scheme,
            mask: maskOf(record.scheme, stack),
            stack: stack.join('.'),
            tabs: this.bucket(record.scheme, stack.join('.')),
        }));
    }

    /**
     * Every bucket, for the sweep operation and for debugging.
     * @returns {{ root: string, stack: string, mask: string, tabs: object[] }[]}
     */
    entries () {
        const out = [];
        for (const [key, set] of this.#buckets) {
            const cut = key.indexOf('/');
            const root = key.slice(0, cut);
            const stack = key.slice(cut + 1);
            out.push({ root, stack, mask: maskOf(root, stack), tabs: [...set] });
        }
        return out;
    }

    /** @returns {number} how many tabs the index holds */
    get size () {
        return this.#byTabId.size;
    }
}

/**
 * The query mask for a scheme root and reversed label stack.
 * @param {string} root
 * @param {string[]} stack
 * @returns {string} e.g. `*.dildo.biz` or `about:`
 */
export function maskOf (root, stack) {
    const host = [...stack].reverse().join('.');
    if (host === '') return `${root}:`;
    return `*.${host}`;
}

/**
 * Whether a hostname is covered by a mapping key. The key matches the
 * host exactly, or as a dot-suffix of it, so `example.com` covers
 * `www.example.com` and `example.com` but not `notexample.com`.
 * @param {string} hostname
 * @param {string} key
 * @returns {boolean}
 */
export function hostMatches (hostname, key) {
    const host = stripWww(hostname);
    const bare = stripWww(key);
    if (bare === '') return false;
    return host === bare || host.endsWith(`.${bare}`);
}
