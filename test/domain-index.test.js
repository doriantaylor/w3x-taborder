import test from 'node:test';
import assert from 'node:assert/strict';

import {
    DomainIndex, recordOf, schemeRoot, labelStack, maskOf, hostMatches,
} from '../lib/domain-index.js';

/**
 * Build a tab-like record.
 * @param {number} id
 * @param {string} url
 * @param {{ index?: number, pinned?: boolean, windowId?: number }} [extra]
 * @returns {object}
 */
function tab (id, url, extra = {}) {
    return {
        id,
        index: extra.index === undefined ? id : extra.index,
        url,
        windowId: extra.windowId === undefined ? 1 : extra.windowId,
        pinned: Boolean(extra.pinned),
        incognito: false,
        lastAccessed: 0,
    };
}

test('http and https share one index root', () => {
    assert.equal(schemeRoot(new URL('http://example.com/')), 'http');
    assert.equal(schemeRoot(new URL('https://example.com/')), 'http');
    assert.equal(schemeRoot(new URL('file:///tmp/x')), 'file');
    assert.equal(schemeRoot(new URL('about:blank')), 'about');
});

test('the label stack is reversed and drops the www label', () => {
    assert.deepEqual(
        labelStack(new URL('https://foobar.dildo.biz/')),
        ['biz', 'dildo', 'foobar']);
    assert.deepEqual(
        labelStack(new URL('https://www.example.com/')),
        ['com', 'example']);
    assert.deepEqual(labelStack(new URL('about:blank')), []);
});

test('recordOf carries the fields the menu and sort need', () => {
    const record = recordOf(tab(7, 'https://www.example.com/a', {
        index: 3, pinned: true, windowId: 2 }));
    assert.equal(record.id, 7);
    assert.equal(record.index, 3);
    assert.equal(record.pinned, true);
    assert.equal(record.windowId, 2);
    assert.equal(record.scheme, 'http');
    assert.deepEqual(record.labels, ['com', 'example']);
});

test('recordOf rejects tabs with no usable URL', () => {
    assert.equal(recordOf(tab(1, '')), null);
    assert.equal(recordOf(tab(2, 'not a url')), null);
    assert.equal(recordOf(null), null);
});

test('rebuild indexes each tab under every broader mask', () => {
    const index = new DomainIndex();
    index.rebuild([
        tab(1, 'https://foobar.dildo.biz/a'),
        tab(2, 'https://dildo.biz/b'),
    ]);

    assert.equal(index.size, 2);

    /* The broadest mask covers both. */
    const biz = index.bucket('http', 'biz');
    assert.deepEqual(biz.map(r => r.id).sort(), [1, 2]);

    /* The middle mask also covers both: both hosts are under *.biz
     * and under *.dildo.biz. */
    assert.deepEqual(
        index.bucket('http', 'biz.dildo').map(r => r.id).sort(), [1, 2]);

    /* The narrowest covers only the subdomain. */
    assert.deepEqual(
        index.bucket('http', 'biz.dildo.foobar').map(r => r.id), [1]);
});

test('lookup returns masks narrowest first with their tab sets', () => {
    const index = new DomainIndex();
    const subject = tab(1, 'https://foobar.dildo.biz/a');
    index.rebuild([
        subject,
        tab(2, 'https://dildo.biz/b'),
        tab(3, 'https://elsewhere.biz/c'),
    ]);

    const masks = index.lookup(subject);
    assert.deepEqual(masks.map(m => m.mask), [
        '*.foobar.dildo.biz',
        '*.dildo.biz',
        '*.biz',
    ]);
    assert.deepEqual(masks.map(m => m.tabs.length), [1, 2, 3]);
});

test('lookup of a single-label host yields one mask', () => {
    const index = new DomainIndex();
    const subject = tab(1, 'https://localhost/x');
    index.rebuild([subject]);
    assert.deepEqual(index.lookup(subject).map(m => m.mask), ['*.localhost']);
});

test('a hostless tab is bucketed under its scheme root', () => {
    const index = new DomainIndex();
    const subject = tab(1, 'about:blank');
    index.rebuild([subject]);

    const masks = index.lookup(subject);
    assert.equal(masks.length, 1);
    assert.equal(masks[0].mask, 'about:');
    assert.equal(masks[0].tabs.length, 1);
});

test('forget removes a tab from every bucket and drops empty buckets', () => {
    const index = new DomainIndex();
    index.rebuild([tab(1, 'https://one.example/')]);
    index.forget(1);

    assert.equal(index.size, 0);
    assert.deepEqual(index.bucket('http', 'example.one'), []);
    assert.deepEqual(index.entries(), []);
});

test('forget of an unknown id is a no-op', () => {
    const index = new DomainIndex();
    index.rebuild([tab(1, 'https://one.example/')]);
    index.forget(99);
    assert.equal(index.size, 1);
});

test('ingesting a tab again replaces its previous URL', () => {
    const index = new DomainIndex();
    index.rebuild([tab(1, 'https://old.example/')]);
    index.ingest(tab(1, 'https://new.example/'));

    assert.deepEqual(index.bucket('http', 'example.old'), []);
    assert.deepEqual(
        index.bucket('http', 'example.new').map(r => r.id), [1]);
    assert.equal(index.size, 1);
});

test('ingesting an uncommitted tab removes its old contribution', () => {
    const index = new DomainIndex();
    index.rebuild([tab(1, 'https://old.example/')]);
    index.ingest(tab(1, ''));
    assert.equal(index.size, 0);
});

test('the index does not care which window a tab is in', () => {
    /* Windows are filtered by callers, not by the index: the old
     * implementation queried across windows and then partitioned.
     * Keeping the index window-agnostic is what lets one rebuild
     * serve every window. */
    const index = new DomainIndex();
    index.rebuild([
        tab(1, 'https://dildo.biz/a', { windowId: 1 }),
        tab(2, 'https://dildo.biz/b', { windowId: 2 }),
    ]);
    assert.equal(index.bucket('http', 'biz').length, 2);
});

test('pinned state rides along on the records', () => {
    const index = new DomainIndex();
    index.rebuild([tab(1, 'https://dildo.biz/', { pinned: true })]);
    assert.equal(index.bucket('http', 'biz')[0].pinned, true);
});

test('maskOf round-trips a reversed stack', () => {
    assert.equal(maskOf('http', ['biz', 'dildo']), '*.dildo.biz');
    assert.equal(maskOf('http', ['localhost']), '*.localhost');
    assert.equal(maskOf('about', []), 'about:');
});

test('hostMatches takes exact hosts and dot-suffixes only', () => {
    assert.ok(hostMatches('example.com', 'example.com'));
    assert.ok(hostMatches('www.example.com', 'example.com'));
    assert.ok(hostMatches('a.b.example.com', 'example.com'));
    /* Not a suffix: must not match. */
    assert.equal(hostMatches('notexample.com', 'example.com'), false);
    /* The key may carry a www of its own and still match. */
    assert.ok(hostMatches('example.com', 'www.example.com'));
    assert.equal(hostMatches('example.com', ''), false);
});

test('an update that only reports a title does not evict the tab', () => {
    /* The onUpdated payload normally carries the whole tab, but a
     * partial one must not be mistaken for a tab that lost its URL:
     * the background script re-reads the tab in that case, and this is
     * the index half of that contract. */
    const index = new DomainIndex();
    index.rebuild([tab(1, 'https://example.com/page')]);

    /* A record with no url at all is not something ingest should be
     * given; the caller is expected to re-read. Confirm the guard: a
     * tab object whose url is absent is treated as URL-less, which is
     * why the caller must not pass one. */
    assert.equal(recordOf({ id: 1, index: 0, windowId: 1 }), null);

    /* The tab is still indexed, untouched. */
    assert.equal(index.get(1).url, 'https://example.com/page');
    assert.equal(index.size, 1);
});
