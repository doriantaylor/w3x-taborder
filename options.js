/* Options page.
 *
 * Two checkboxes kept in storage.sync, the bookmark-permission
 * request, and the domain -> folder mapping table that drives the
 * dismiss feature.
 *
 * The permission request lives here because `permissions.request()`
 * must be called from a user gesture. That is also the answer to the
 * complaint that the old build asked for bookmark access at install
 * time with no explanation: it now asks when you ask it to, next to
 * the text that says why.
 */

import { flattenFolders } from './lib/dismiss.js';

const api = typeof browser !== 'undefined' ? browser : chrome;

const MAP_KEY = 'dismiss-map';

/**
 * Read the stored mapping.
 * @returns {Promise<Record<string, string>>}
 */
async function readMap () {
    const stored = await api.storage.sync.get(MAP_KEY);
    return stored[MAP_KEY] || {};
}

/**
 * Write the mapping. An empty map is stored as an empty object rather
 * than deleted, so "no mappings" and "never used" stay distinct.
 * @param {Record<string, string>} map
 * @returns {Promise<void>}
 */
async function writeMap (map) {
    await api.storage.sync.set({ [MAP_KEY]: map });
}

/**
 * Bind a checkbox to a storage key.
 * @param {string} id element id
 * @param {string} key storage key
 * @returns {Promise<void>}
 */
async function bindCheckbox (id, key) {
    const input = document.getElementById(id);
    input.addEventListener('change', () => {
        api.storage.sync.set({ [key]: input.checked });
    });

    const stored = await api.storage.sync.get(key);
    if (key in stored) input.checked = stored[key];
}

/**
 * Every bookmark folder, flat and ordered, or an empty list when the
 * permission has not been granted.
 * @returns {Promise<{ id: string, title: string, depth: number }[]>}
 */
async function folders () {
    if (!await api.permissions.contains({ permissions: ['bookmarks'] })) {
        return [];
    }
    return flattenFolders(await api.bookmarks.getTree());
}

/**
 * Render one mapping row.
 * @param {Record<string, string>} map the current mapping, updated in place
 * @param {string} domain
 * @param {string} folderId
 * @param {{ id: string, title: string, depth: number }[]} tree
 * @returns {HTMLTableRowElement}
 */
function mappingRow (map, domain, folderId, tree) {
    const row = document.createElement('tr');

    const domainCell = document.createElement('td');
    domainCell.className = 'domain';
    const domainInput = document.createElement('input');
    domainInput.type = 'text';
    domainInput.value = domain;
    domainInput.placeholder = 'example.com';
    domainInput.addEventListener('change', async () => {
        const next = domainInput.value.trim().toLowerCase();
        delete map[domain];
        if (next !== '') map[next] = folderId;
        domain = next;
        await writeMap(map);
    });
    domainCell.append(domainInput);

    const folderCell = document.createElement('td');
    folderCell.className = 'folder';
    const select = document.createElement('select');

    /* The stored folder may have been deleted since it was chosen.
     * Keep it visible as [missing] rather than silently repointing the
     * mapping at some other folder. */
    const known = tree.some(folder => folder.id === folderId);
    if (!known) {
        const option = document.createElement('option');
        option.value = folderId;
        option.textContent = '[missing]';
        option.className = 'missing';
        select.append(option);
    }

    for (const folder of tree) {
        const option = document.createElement('option');
        option.value = folder.id;
        option.textContent = '\u00A0'.repeat(folder.depth * 2) + folder.title;
        select.append(option);
    }
    select.value = folderId;
    select.addEventListener('change', async () => {
        map[domain] = select.value;
        await writeMap(map);
    });
    folderCell.append(select);

    const removeCell = document.createElement('td');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', async () => {
        delete map[domain];
        await writeMap(map);
        row.remove();
    });
    removeCell.append(remove);

    row.append(domainCell, folderCell, removeCell);
    return row;
}

/**
 * Render the whole table.
 * @param {Record<string, string>} map
 * @param {{ id: string, title: string, depth: number }[]} tree
 * @returns {void}
 */
function renderMapping (map, tree) {
    const body = document.getElementById('mapping');
    body.replaceChildren();
    for (const [domain, folderId] of Object.entries(map)) {
        body.append(mappingRow(map, domain, folderId, tree));
    }
}

/**
 * Add a blank row for a new mapping.
 * @param {Record<string, string>} map
 * @param {{ id: string, title: string, depth: number }[]} tree
 * @returns {void}
 */
function addRow (map, tree) {
    const body = document.getElementById('mapping');
    const row = mappingRow(map, '', tree[0] ? tree[0].id : '', tree);
    body.append(row);
    row.querySelector('input').focus();
}

/**
 * Show or hide the parts of the page that need bookmark access.
 * @param {boolean} granted
 * @returns {void}
 */
function applyPermission (granted) {
    document.getElementById('grant').classList.toggle('hidden', granted);
    document.getElementById('granted').classList.toggle('hidden', !granted);
    document.getElementById('mapping-section').classList.toggle(
        'hidden', !granted);
    document.getElementById('no-permission').classList.toggle(
        'hidden', granted);
}

/**
 * Wire the page up.
 * @returns {Promise<void>}
 */
async function main () {
    await Promise.all([
        bindCheckbox('context-menu', 'context-menu'),
        bindCheckbox('pinned', 'pinned-tabs'),
    ]);

    let granted = await api.permissions.contains({ permissions: ['bookmarks'] });
    applyPermission(granted);

    document.getElementById('grant').addEventListener('click', async () => {
        granted = await api.permissions.request({ permissions: ['bookmarks'] });
        applyPermission(granted);
        if (granted) renderMapping(await readMap(), await folders());
    });

    const map = await readMap();
    const tree = await folders();

    if (granted) renderMapping(map, tree);

    document.getElementById('add').addEventListener('click', () => {
        addRow(map, tree);
    });
}

main();
