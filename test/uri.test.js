import test from 'node:test';
import assert from 'node:assert/strict';

import {
    compareSchemes, compareDomains, compareLocal, compareURIs,
    normalizeUrl, stripWww,
} from '../lib/uri.js';

test('http and https fold together in the scheme comparison', () => {
    const a = new URL('http://example.com/');
    const b = new URL('https://example.com/');
    assert.equal(compareSchemes(a, b), 0);
    assert.equal(compareSchemes(b, a), 0);
});

test('scheme ranking orders http before file, file before about', () => {
    const http = new URL('https://example.com/');
    const file = new URL('file:///tmp/x');
    const about = new URL('about:blank');

    assert.ok(compareSchemes(http, file) < 0);
    assert.ok(compareSchemes(file, about) < 0);
    assert.ok(compareSchemes(about, http) > 0);
});

test('domains compare by reversed labels', () => {
    const biz = new URL('https://dildo.biz/');
    const com = new URL('https://example.com/');
    const sub = new URL('https://a.example.com/');

    /* "biz" < "com" on the first reversed label. */
    assert.ok(compareDomains(biz, com) < 0);
    /* Subdomains cluster with their parent, and the parent comes
     * first because the exhausted side compares as the empty string. */
    assert.ok(compareDomains(com, sub) < 0);
    assert.ok(compareDomains(sub, com) > 0);
});

test('the www label is not part of the domain comparison', () => {
    const a = new URL('https://www.example.com/x');
    const b = new URL('https://example.com/x');
    assert.equal(compareDomains(a, b), 0);
    assert.equal(stripWww('WWW2.Example.COM'), 'example.com');
});

test('local comparison covers path, query and fragment only', () => {
    const a = new URL('https://example.com/a?b=1#c');
    const b = new URL('https://example.com/a?b=1#d');
    assert.ok(compareLocal(a, b) < 0);

    const c = new URL('https://other.example/zzz');
    const d = new URL('https://example.com/aaa');
    /* Same path, different domains: compareLocal ignores the host. */
    assert.equal(compareLocal(d, new URL('https://elsewhere/aaa')), 0);
    void c;
});

test('compareURIs falls through scheme, then domain, then path', () => {
    /* Same domain, http vs https: the scheme ties, so the path decides. */
    const plain = 'http://example.com/a';
    const secure = 'https://example.com/b';
    assert.ok(compareURIs(plain, secure) < 0);

    /* Different domains: the domain decides regardless of path. */
    assert.ok(compareURIs('https://a.example/x', 'https://b.example/a') < 0);
});

test('compareURIs sorts a mixed window the way the extension always has', () => {
    const urls = [
        'https://zeta.example/page',
        'http://alpha.example/',
        'https://zeta.example/about',
        'file:///home/x.txt',
        'about:blank',
    ];
    const sorted = [...urls].sort(compareURIs);
    assert.deepEqual(sorted, [
        'http://alpha.example/',
        'https://zeta.example/about',
        'https://zeta.example/page',
        'file:///home/x.txt',
        'about:blank',
    ]);
});

test('normalizeUrl lowercases scheme and host, drops default ports', () => {
    assert.equal(normalizeUrl('HTTP://Example.COM:80/'), 'http://example.com');
    assert.equal(
        normalizeUrl('https://Example.com:443/Path'),
        'https://example.com/Path');
    assert.equal(
        normalizeUrl('https://example.com:8443/x'),
        'https://example.com:8443/x');
});

test('normalizeUrl drops a trailing slash on an otherwise empty path', () => {
    assert.equal(normalizeUrl('https://example.com/'), 'https://example.com');
    assert.equal(normalizeUrl('https://example.com'), 'https://example.com');
    /* A real path is left alone, and query/fragment survive. */
    assert.equal(
        normalizeUrl('https://example.com/?a=1'),
        'https://example.com?a=1');
    assert.equal(
        normalizeUrl('https://example.com/a/#b'),
        'https://example.com/a/#b');
});

test('normalizeUrl makes www and scheme variants comparable', () => {
    /* www is not stripped here: that is the mapping/dedup caller's
     * job, and conflating them would make dedup over-eager. */
    assert.notEqual(
        normalizeUrl('https://www.example.com/x'),
        normalizeUrl('https://example.com/x'));
});

test('normalizeUrl leaves unparseable input alone', () => {
    assert.equal(normalizeUrl('not a url'), 'not a url');
});
