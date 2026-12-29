import test from 'node:test';
import assert from 'node:assert/strict';

import {
    supportsTabContext, menuContexts, groupMenu, groupSubmenus, flatten,
    ROOT_ID,
} from '../lib/menus.js';
import { DomainIndex } from '../lib/domain-index.js';
import { dismissSubmenus } from '../lib/menus.js';
import { makeTab } from './fakes.js';

test('the tab context is detected from the ContextType enum', () => {
    assert.equal(supportsTabContext({ ContextType: { TAB: 'tab' } }), true);
    assert.equal(supportsTabContext({ ContextType: { PAGE: 'page' } }), false);
    assert.equal(supportsTabContext({}), false);
    assert.equal(supportsTabContext(undefined), false);
});

test('menu contexts fall back to the action context below Chrome 150', () => {
    assert.deepEqual(
        menuContexts({ ContextType: { TAB: 'tab' } }), ['tab', 'page']);
    /* No throw, no `tab`: the fallback path. */
    assert.deepEqual(menuContexts({ ContextType: {} }), ['action', 'page']);
    assert.deepEqual(menuContexts(undefined), ['action', 'page']);
});

test('a mask of tabs already filling the window is skipped', () => {
    const tabs = [
        makeTab(1, 'https://dildo.biz/a', { index: 0 }),
        makeTab(2, 'https://dildo.biz/b', { index: 1 }),
    ];
    const item = groupMenu({
        id: 'x',
        mask: '*.dildo.biz',
        mine: tabs,
        other: [],
        windowIds: [1, 2],
    });
    assert.equal(item, null);
});

test('a mask with tabs elsewhere offers two variants', () => {
    /* `mine` carries only the covered tabs of this window, as
     * groupSubmenus passes it. One covered tab out of two in the
     * window, plus one elsewhere, is the two-variant case. */
    const mine = [makeTab(1, 'https://dildo.biz/a', { index: 0 })];
    const other = [makeTab(3, 'https://dildo.biz/c', { windowId: 2 })];
    const item = groupMenu({
        id: 'x',
        mask: '*.dildo.biz',
        mine,
        other,
        windowIds: [1, 2],
    });

    assert.equal(item.title, '*.dildo.biz');
    assert.equal(item.children.length, 2);
    assert.match(item.children[0].title, /From This Window Only \(1\)/);
    assert.match(item.children[1].title, /From All Windows \(2\)/);
});

test('a mask covering the whole window is a single recycling item', () => {
    /* All of this window's tabs are covered and more live elsewhere:
     * there is nothing to reorder here, so the single item just means
     * "bring the rest over", and the count includes them. */
    const mine = [
        makeTab(1, 'https://dildo.biz/a', { index: 0 }),
        makeTab(2, 'https://dildo.biz/b', { index: 1 }),
    ];
    const other = [makeTab(3, 'https://dildo.biz/c', { windowId: 2 })];
    const item = groupMenu({
        id: 'x',
        mask: '*.dildo.biz',
        mine,
        other,
        windowIds: [1, 2],
    });
    assert.equal(item.recycle, true);
    assert.equal(item.children, undefined);
    assert.equal(item.title, '*.dildo.biz (3)');
});

test('groupSubmenus walks the active tab masks narrowest first', () => {
    const index = new DomainIndex();
    const tabs = [
        makeTab(1, 'https://foobar.dildo.biz/a', { index: 0, active: true }),
        makeTab(2, 'https://other.biz/b', { index: 1 }),
    ];
    index.rebuild(tabs);

    const group = groupSubmenus({
        index,
        active: tabs[0],
        windowTabs: tabs,
        includePinned: false,
    });

    /* Every mask has somewhere to move to only if tabs live
     * elsewhere; here they are all in this window, so each mask that
     * is a strict subset offers a reorder, and the widest (which is
     * the whole window) is skipped. */
    const titles = group.items.map(item => item.title);
    assert.ok(titles.some(title => title.startsWith('*.foobar.dildo.biz')));
    assert.ok(titles.some(title => title.startsWith('*.dildo.biz')));
    assert.equal(group.enabled, true);
});

test('groupSubmenus excludes pinned tabs unless asked for them', () => {
    const index = new DomainIndex();
    const tabs = [
        makeTab(1, 'https://dildo.biz/a', { index: 0, active: true, pinned: true }),
        makeTab(2, 'https://dildo.biz/b', { index: 1 }),
        makeTab(3, 'https://elsewhere.example/c', { index: 2 }),
    ];
    index.rebuild(tabs);

    const excluded = groupSubmenus({
        index, active: tabs[1], windowTabs: tabs, includePinned: false });
    const included = groupSubmenus({
        index, active: tabs[1], windowTabs: tabs, includePinned: true });

    /* With pinned excluded, the dildo mask covers only tab 2; with
     * pinned included it covers both. The tab counts are the visible
     * difference. */
    const count = (group, prefix) => group.items
        .filter(item => item.title.startsWith(prefix))
        .flatMap(item => item.children || [item])
        .map(item => item.tabs.length)[0];

    assert.equal(count(excluded, '*.dildo.biz'), 1);
    assert.equal(count(included, '*.dildo.biz'), 2);
});

test('groupSubmenus reports disabled for a tab with no URL', () => {
    const index = new DomainIndex();
    const blank = makeTab(1, '');
    const group = groupSubmenus({
        index, active: blank, windowTabs: [blank], includePinned: false });
    assert.deepEqual(group, { enabled: false, items: [] });
});

test('every described item hangs off the root or another described item', () => {
    const index = new DomainIndex();
    const tabs = [
        makeTab(1, 'https://a.example/x', { index: 0, active: true }),
        makeTab(2, 'https://b.other/y', { index: 1 }),
        makeTab(3, 'https://b.other/z', { index: 2, windowId: 2 }),
    ];
    index.rebuild(tabs);

    const group = groupSubmenus({
        index, active: tabs[0], windowTabs: [tabs[0], tabs[1]],
        includePinned: false });

    const flat = flatten(group.items);
    const known = new Set(flat.map(item => item.id));
    for (const item of flat) {
        assert.ok(item.parentId === ROOT_ID || known.has(item.parentId),
            `${item.id} has an unknown parent ${item.parentId}`);
    }
});

test('dismiss offers one item per mapped domain with tabs here (AC.8)', () => {
    const windowTabs = [
        makeTab(1, 'https://example.com/a', { active: true }),
        makeTab(2, 'https://www.example.com/b'),
        makeTab(3, 'https://other.example/c'),
    ];
    const map = {
        'example.com': { folderId: 'a', title: 'Folder A' },
        'other.example': { folderId: 'b', title: 'Folder B' },
    };

    const dismiss = dismissSubmenus({
        active: windowTabs[0], windowTabs, map, permitted: true });

    const titles = dismiss.items.map(item => item.title);
    assert.ok(titles.some(t => t.startsWith('example.com')
        && t.includes('Folder A') && t.includes('(2)')));
    assert.ok(titles.some(t => t.startsWith('other.example')
        && t.includes('(1)')));
});

test('dismiss skips a mapping whose folder has vanished (AC.8)', () => {
    const windowTabs = [makeTab(1, 'https://example.com/a', { active: true })];
    const dismiss = dismissSubmenus({
        active: windowTabs[0],
        windowTabs,
        map: { 'example.com': { folderId: 'gone', title: null } },
        permitted: true,
    });
    assert.deepEqual(dismiss.items, []);
    assert.equal(dismiss.enabled, false);
});

test('dismiss is disabled, not absent, without permission (AC.10)', () => {
    const windowTabs = [makeTab(1, 'https://example.com/a', { active: true })];
    const dismiss = dismissSubmenus({
        active: windowTabs[0],
        windowTabs,
        map: { 'example.com': { folderId: 'a', title: 'Folder A' } },
        permitted: false,
    });
    assert.equal(dismiss.enabled, false);
    assert.equal(dismiss.needsPermission, true);
    /* The items are still described, so the feature is discoverable. */
    assert.equal(dismiss.items.length, 1);
});

test('dismiss adds a sweep item only when more than one domain is present', () => {
    const two = [
        makeTab(1, 'https://example.com/a', { active: true }),
        makeTab(2, 'https://other.example/b'),
    ];
    const map = {
        'example.com': { folderId: 'a', title: 'A' },
        'other.example': { folderId: 'b', title: 'B' },
    };
    const many = dismissSubmenus({
        active: two[0], windowTabs: two, map, permitted: true });
    assert.ok(many.items.some(item => item.sweep === true));

    const one = dismissSubmenus({
        active: two[0], windowTabs: [two[0]], map, permitted: true });
    assert.equal(one.items.some(item => item.sweep === true), false);
});

test('a window with a pinned tab of another domain is not misread as recycled', () => {
    /* The review's case: one pinned tab on another domain, one unpinned
     * tab matching the mask. Every tab of the *window* is not covered,
     * so this is not a no-op: it has to offer something. Comparing
     * `mine` against the whole window id list got this wrong whenever
     * pinned tabs were excluded. */
    const index = new DomainIndex();
    const tabs = [
        makeTab(1, 'https://elsewhere.example/', { index: 0, pinned: true }),
        makeTab(2, 'https://dildo.biz/a', { index: 1, active: true }),
    ];
    index.rebuild(tabs);

    const group = groupSubmenus({
        index, active: tabs[1], windowTabs: tabs, includePinned: false });

    /* A menu is offered rather than the mask being skipped as a
     * no-op. */
    assert.equal(group.enabled, true);
    for (const item of group.items) {
        assert.equal(item.recycle !== true || item.children !== undefined,
            true, 'a recycling item must have somewhere to move tabs from');
    }
});

test('partition keeps incognito and normal tabs apart', () => {
    const index = new DomainIndex();
    const normal = makeTab(1, 'https://dildo.biz/a', { index: 0, active: true });
    const secret = {
        ...makeTab(2, 'https://dildo.biz/b', { index: 0, windowId: 2 }),
        incognito: true,
    };
    index.rebuild([normal, secret]);

    const group = groupSubmenus({
        index, active: normal, windowTabs: [normal], includePinned: false });

    /* The incognito tab must not appear as an "elsewhere" destination:
     * neither engine can move tabs across profiles, so offering it
     * would promise a move that fails. */
    for (const item of flatten(group.items)) {
        if (!item.tabs) continue;
        for (const tab of item.tabs) {
            assert.notEqual(tab.id, 2,
                'an incognito tab was offered as a destination');
        }
    }
});
