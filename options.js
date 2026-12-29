/* Options page.
 *
 * Two checkboxes, kept in storage.sync. The mapping table and the
 * bookmarks permission request are added by the dismiss branch; this
 * page stays honest about what the build currently does.
 */

const api = typeof browser !== 'undefined' ? browser : chrome;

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

await Promise.all([
    bindCheckbox('context-menu', 'context-menu'),
    bindCheckbox('pinned', 'pinned-tabs'),
]);
