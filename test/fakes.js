/* A fake WebExtension API for tests.
 *
 * Only the calls the extension actually makes exist here. An
 * intentional omission is `tabs.reload`: several acceptance criteria
 * assert that nothing reloads a tab, and a call to a missing method
 * fails loudly instead of passing silently.
 */

/**
 * Build a tab record.
 * @param {number} id
 * @param {string} url
 * @param {{ index?: number, windowId?: number, pinned?: boolean, lastAccessed?: number }} [extra]
 * @returns {object}
 */
export function makeTab (id, url, extra = {}) {
    return {
        id,
        url,
        index: extra.index === undefined ? id : extra.index,
        windowId: extra.windowId === undefined ? 1 : extra.windowId,
        pinned: Boolean(extra.pinned),
        incognito: false,
        lastAccessed: extra.lastAccessed || 0,
        active: Boolean(extra.active),
    };
}

/**
 * A fake `tabs` namespace that models a single mutable strip.
 * @param {object[]} initial
 * @returns {object} the namespace, with a `log` of calls made
 */
export function fakeTabs (initial) {
    const tabs = initial.map(tab => ({ ...tab }));

    const api = {
        log: [],
        tabs,

        /**
         * @param {object} query
         * @returns {Promise<object[]>}
         */
        async query (query = {}) {
            api.log.push(['query', query]);
            return tabs.filter(tab => {
                if (query.windowId !== undefined &&
                    tab.windowId !== query.windowId) return false;
                if (query.active !== undefined && tab.active !== query.active)
                    return false;
                if (query.pinned !== undefined && tab.pinned !== query.pinned)
                    return false;
                return true;
            }).map(tab => ({ ...tab }));
        },

        /**
         * Move one tab. Mirrors the browser's splice semantics.
         * @param {number} id
         * @param {{ windowId?: number, index: number }} spec
         * @returns {Promise<object>}
         */
        async move (id, spec) {
            api.log.push(['move', id, spec]);
            const tab = tabs.find(candidate => candidate.id === id);
            if (!tab) throw new Error(`no such tab ${id}`);

            const target = spec.windowId === undefined
                ? tab.windowId : spec.windowId;

            /* Pull it out of its old strip and renumber. */
            const from = tabs.filter(other =>
                other.windowId === tab.windowId && other.id !== id)
                .sort((a, b) => a.index - b.index);
            if (tab.windowId !== target) tab.windowId = target;

            const dest = tabs.filter(other =>
                other.windowId === target && other.id !== id)
                .sort((a, b) => a.index - b.index);

            dest.splice(Math.min(spec.index, dest.length), 0, tab);
            dest.forEach((other, i) => { other.index = i; });

            if (tab.windowId !== target) {
                from.forEach((other, i) => { other.index = i; });
            }

            return { ...tab };
        },

        /**
         * @param {number} id
         * @param {object} changes
         * @returns {Promise<object>}
         */
        async update (id, changes) {
            api.log.push(['update', id, changes]);
            const tab = tabs.find(candidate => candidate.id === id);
            if (!tab) throw new Error(`no such tab ${id}`);
            Object.assign(tab, changes);
            return { ...tab };
        },

        /**
         * @param {number} id
         * @returns {Promise<void>}
         */
        async remove (id) {
            api.log.push(['remove', id]);
            const at = tabs.findIndex(tab => tab.id === id);
            if (at >= 0) tabs.splice(at, 1);
        },
    };

    return api;
}

/**
 * A fake `windows` namespace holding a list of window ids.
 * @returns {object}
 */
export function fakeWindows () {
    const api = {
        log: [],
        next: 10,

        async create (spec) {
            api.log.push(['create', spec]);
            const id = api.next++;
            if (spec && spec.tabId !== undefined) {
                api.created = { id, seed: spec.tabId };
            }
            return { id };
        },
    };
    return api;
}

/**
 * A fake `bookmarks` namespace over an in-memory tree.
 * @returns {object}
 */
export function fakeBookmarks () {
    const nodes = new Map([
        ['root', { id: 'root', type: 'folder', title: '', children: ['a'] }],
        ['a', { id: 'a', type: 'folder', title: 'Folder A', children: [] }],
    ]);

    const api = {
        log: [],
        nodes,

        async get (id) {
            api.log.push(['get', id]);
            const node = nodes.get(id);
            if (!node) throw new Error('no such bookmark');
            return [{ ...node }];
        },

        async getChildren (id) {
            api.log.push(['getChildren', id]);
            const node = nodes.get(id);
            if (!node) throw new Error('no such folder');
            return node.children.map(childId => ({ ...nodes.get(childId) }));
        },

        async getTree () {
            api.log.push(['getTree']);
            return [{ ...nodes.get('root'), children: [
                { ...nodes.get('a'), children: [] }] }];
        },

        async search () {
            throw new Error('bookmarks.search must not be used: it cannot ' +
                'be scoped to a folder');
        },

        async create (info) {
            api.log.push(['create', info]);
            const id = `bm-${nodes.size}`;
            nodes.set(id, {
                id, type: 'bookmark', title: info.title, url: info.url,
            });
            const parent = nodes.get(info.parentId);
            if (!parent) throw new Error('no such parent folder');
            parent.children.push(id);
            return { ...nodes.get(id) };
        },
    };

    return api;
}

/**
 * A fake `storage.sync` namespace.
 * @param {object} [initial]
 * @returns {object}
 */
export function fakeStorage (initial = {}) {
    const data = { ...initial };
    return {
        log: [],
        data,
        async get (keys) {
            this.log.push(['get', keys]);
            if (keys === undefined || keys === null) return { ...data };
            const list = Array.isArray(keys) ? keys : [keys];
            const out = {};
            for (const key of list) {
                if (key in data) out[key] = data[key];
            }
            return out;
        },
        async set (values) {
            this.log.push(['set', values]);
            Object.assign(data, values);
        },
    };
}
