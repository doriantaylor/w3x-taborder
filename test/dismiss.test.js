import test from 'node:test';
import assert from 'node:assert/strict';

import {
    covers, matchingDomains, folderUrlSet, resolveMap, dismissInto, sweep,
    flattenFolders,
} from '../lib/dismiss.js';
import { normalizeUrl } from '../lib/uri.js';
import { fakeBookmarks, makeTab } from './fakes.js';

/**
 * A bookmarks fake with a folder already holding one URL.
 * @param {string[]} [existing]
 * @returns {object}
 */
function bookmarksWith (existing = []) {
    const bookmarks = fakeBookmarks();
    bookmarks.nodes.get('a').children = existing.map((url, i) => {
        const id = `pre-${i}`;
        bookmarks.nodes.set(id, {
            id, type: 'bookmark', title: `Existing ${i}`, url,
        });
        return id;
    });
    return bookmarks;
}

test('a mapping key covers the host and its dot-suffixes only', () => {
    assert.ok(covers('https://example.com/a', 'example.com'));
    assert.ok(covers('https://www.example.com/a', 'example.com'));
    assert.ok(covers('https://deep.example.com/a', 'example.com'));
    assert.equal(covers('https://notexample.com/a', 'example.com'), false);
    assert.equal(covers('about:blank', 'example.com'), false);
    assert.equal(covers('not a url', 'example.com'), false);
});

test('the most specific mapping wins for a tab', () => {
    const map = {
        'example.com': 'a',
        'sub.example.com': 'b',
        'other.example': 'c',
    };
    assert.deepEqual(
        matchingDomains(map, 'https://sub.example.com/x'),
        ['sub.example.com', 'example.com']);
    assert.deepEqual(matchingDomains(map, 'https://example.com/x'),
        ['example.com']);
    assert.deepEqual(matchingDomains(map, 'https://nothing.invalid/'),
        []);
});

test('the folder URL set is normalized and ignores subfolders', async () => {
    const bookmarks = fakeBookmarks();
    bookmarks.nodes.get('a').children = ['pre-1', 'pre-2'];
    bookmarks.nodes.set('pre-1', {
        id: 'pre-1', type: 'bookmark',
        url: 'HTTPS://Example.COM:443/',
    });
    bookmarks.nodes.set('pre-2', { id: 'pre-2', type: 'folder', title: 'nested' });

    const set = await folderUrlSet(bookmarks, 'a');
    assert.equal(set.size, 1, 'the subfolder contributes nothing');
    assert.ok(set.has(normalizeUrl('https://example.com/')));

    /* Only one getChildren call, by folder. */
    assert.deepEqual(bookmarks.log, [['getChildren', 'a']]);
});

test('deduplication never calls bookmarks.search', async () => {
    const bookmarks = bookmarksWith(['https://example.com/a']);
    await dismissInto(
        { bookmarks, tabs: { remove: async () => {} } }, 'a',
        [makeTab(1, 'https://example.com/b')]);
    /* The fake throws on search, so reaching it would have failed. */
    for (const [method] of bookmarks.log) {
        assert.notEqual(method, 'search');
    }
});

test('a URL already in the folder creates no duplicate (AC.7)', async () => {
    const bookmarks = bookmarksWith(['https://example.com/a']);
    const tabs = { remove: async () => {} };

    const result = await dismissInto({ bookmarks, tabs }, 'a', [
        makeTab(1, 'https://example.com/a'),
    ]);

    assert.deepEqual(result.created, []);
    assert.equal(result.skipped, 1);
    /* It is still closed: the tab was already safely filed. */
    assert.deepEqual(result.closed, [1]);
});

test('dedup respects normalization: scheme, port and trailing slash', async () => {
    const bookmarks = bookmarksWith(['http://example.com/page']);
    const result = await dismissInto(
        { bookmarks, tabs: { remove: async () => {} } }, 'a',
        [makeTab(1, 'HTTP://Example.COM:80/page')]);

    /* Same resource as filed, so nothing new. */
    assert.deepEqual(result.created, []);
});

test('duplicates within one batch create exactly one bookmark (AC.7)', async () => {
    const bookmarks = fakeBookmarks();
    const result = await dismissInto(
        { bookmarks, tabs: { remove: async () => {} } }, 'a', [
            makeTab(1, 'https://example.com/x'),
            makeTab(2, 'https://example.com/x'),
            makeTab(3, 'https://example.com/x?utm=1'),
        ]);

    /* Two distinct normalized URLs, so two bookmarks; the exact
     * repeat is deduplicated. */
    assert.equal(result.created.length, 2);
    assert.equal(result.skipped, 1);
    assert.deepEqual(result.closed, [1, 2, 3]);
});

test('www and bare host file separately, since normalization keeps them apart', async () => {
    /* A deliberate limitation rather than an oversight: folding www
     * would mean a bookmark for https://www.example.com/x is "already
     * there" when the user is looking at https://example.com/x, which
     * are not necessarily the same page. The mapping key strips www to
     * decide *which folder* a tab belongs to; the dedup itself does
     * not, and does not claim to. */
    const bookmarks = fakeBookmarks();
    const result = await dismissInto(
        { bookmarks, tabs: { remove: async () => {} } }, 'a', [
            makeTab(1, 'https://example.com/x'),
            makeTab(2, 'https://www.example.com/x'),
        ]);
    assert.equal(result.created.length, 2);
});

test('every tab is bookmarked before it is closed (AC.7)', async () => {
    const calls = [];
    const bookmarks = {
        async getChildren () { return []; },
        async create (info) {
            calls.push(['create', info.url]);
            return info;
        },
    };
    const tabs = {
        async remove (id) { calls.push(['remove', id]); },
    };

    await dismissInto({ bookmarks, tabs }, 'a', [
        makeTab(1, 'https://one.example/'),
        makeTab(2, 'https://two.example/'),
    ]);

    assert.deepEqual(calls, [
        ['create', 'https://one.example/'],
        ['remove', 1],
        ['create', 'https://two.example/'],
        ['remove', 2],
    ]);
});

test('a tab with no URL is closed without being filed', async () => {
    const bookmarks = fakeBookmarks();
    const result = await dismissInto(
        { bookmarks, tabs: { remove: async () => {} } }, 'a',
        [makeTab(1, '')]);
    assert.deepEqual(result.created, []);
    assert.deepEqual(result.closed, [1]);
});

test('a vanished mapped folder is reported, not recreated (AC.8)', async () => {
    const bookmarks = fakeBookmarks();
    const resolved = await resolveMap(bookmarks, {
        'example.com': 'a',
        'gone.example': 'no-such-folder',
    });

    assert.equal(resolved['example.com'].title, 'Folder A');
    assert.equal(resolved['gone.example'].title, null);
    /* Nothing was created to replace it. */
    assert.equal(bookmarks.log.some(([method]) => method === 'create'), false);
});

test('sweep files each mapped domain and leaves the rest alone (AC.7)', async () => {
    const bookmarks = fakeBookmarks();
    /* A second folder for the other domain. */
    bookmarks.nodes.set('b', { id: 'b', type: 'folder', title: 'Folder B', children: [] });
    bookmarks.nodes.get('root').children.push('b');

    const windowTabs = [
        makeTab(1, 'https://example.com/one'),
        makeTab(2, 'https://example.com/two'),
        makeTab(3, 'https://other.example/three'),
        makeTab(4, 'https://unmapped.invalid/four'),
    ];

    const result = await sweep(
        { bookmarks, tabs: { remove: async () => {} } },
        { 'example.com': 'a', 'other.example': 'b' },
        windowTabs);

    assert.deepEqual(Object.keys(result.byDomain).sort(),
        ['example.com', 'other.example']);
    /* The unmapped tab survives. */
    assert.equal(result.closed.includes(4), false);
    assert.deepEqual(result.closed.sort(), [1, 2, 3]);
});

test('sweep honours the most specific mapping per tab', async () => {
    const bookmarks = fakeBookmarks();
    bookmarks.nodes.set('b', { id: 'b', type: 'folder', title: 'Sub', children: [] });

    const result = await sweep(
        { bookmarks, tabs: { remove: async () => {} } },
        { 'example.com': 'a', 'sub.example.com': 'b' },
        [
            makeTab(1, 'https://example.com/x'),
            makeTab(2, 'https://sub.example.com/y'),
        ]);

    assert.deepEqual(result.byDomain['example.com'].map(t => t.id), [1]);
    assert.deepEqual(result.byDomain['sub.example.com'].map(t => t.id), [2]);
    /* And the bookmarks landed in the matching folders. */
    assert.deepEqual(
        bookmarks.nodes.get('a').children.length, 1);
    assert.deepEqual(
        bookmarks.nodes.get('b').children.length, 1);
});

test('flattenFolders walks depth-first with parents before children', () => {
    const tree = [{
        id: 'root', type: 'folder', title: '', children: [
            { id: 'a', type: 'folder', title: 'A', children: [
                { id: 'a1', type: 'folder', title: 'A1', children: [] },
            ] },
            { id: 'b', type: 'folder', title: 'B', children: [] },
            { id: 'leaf', type: 'bookmark', title: 'leaf', url: 'https://x/' },
        ],
    }];

    assert.deepEqual(flattenFolders(tree), [
        { id: 'root', title: '[Root]', depth: 0 },
        { id: 'a', title: 'A', depth: 1 },
        { id: 'a1', title: 'A1', depth: 2 },
        { id: 'b', title: 'B', depth: 1 },
    ]);
});

test('flattenFolders handles an empty or childless tree', () => {
    assert.deepEqual(flattenFolders([]), []);
    assert.deepEqual(
        flattenFolders([{ id: 'r', type: 'folder', title: '', children: [] }]),
        [{ id: 'r', title: '[Root]', depth: 0 }]);
});
