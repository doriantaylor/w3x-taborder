# Manual checks

Everything the extension decides is covered by `pnpm test`, and the
built Chrome package is loaded into a real Chromium by
`node scripts/smoke.mjs`. What neither can reach is browser-level
behaviour: gesture-driven prompts, actual windows moving around, what
Firefox does after being disabled and re-enabled.

There is no Firefox in the environment this was developed in, so the
Firefox half of this file is unrun. Run each step, and record the
outcome in the Result column. **This file is the record of what has and
has not been verified.**

Legend for Result: `pass`, `fail` (with a note), `n/a`.

## Automated coverage, for reference

| Check | Command | Result |
| --- | --- | --- |
| All logic tests | `pnpm test` | pass (118 tests) |
| Both packages build, byte-identically | `pnpm build` twice, compare sha256 | pass |
| Chrome package loads, worker boots, options page renders, permission gated | `node scripts/smoke.mjs` | pass on Chromium 156.0.8078.4, 0 worker errors, `tab` context supported |

The Chromium run above is real: it loaded the built
`dist/w3x-taborder-0.3.0-chrome.zip` unpacked, waited for the service
worker, read the storage defaults back out of it, loaded the options
page over `chrome-extension://` and counted its controls, and confirmed
the mapping section stays hidden until bookmark access is granted.

## Firefox

Load the Firefox package via `about:debugging` → *This Firefox* →
*Load Temporary Add-on*.

### Does it load at all

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| F0a | `npx web-ext lint` against the unpacked Firefox package. | `errors: 0`. Three warnings are expected and harmless: `BACKGROUND_SERVICE_WORKER_IGNORED` (the key is there for Chrome and Firefox ignores it by design) and two version-key warnings from the declaration needing Firefox 140 to be *recognised*. | pass — run 2026-12-29: 0 errors, those three warnings |
| F0b | The question lint cannot answer: load the package and confirm the *background actually starts*. A manifest declaring both `service_worker` and `scripts` is the whole basis for one code base in two browsers, and nothing else checks it. | The toolbar button responds to a click, and right-clicking a tab shows the menus. If the background did not start, neither would happen. | |

### Sorting — AC.2, AC.3

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| F1 | Open a window with tabs from several domains, in no particular order. Click the toolbar button. | Tabs are ordered by scheme, then domain labels back-to-front, then path. Within one URL the most recently used tab comes first. | |
| F2 | Note a tab with a pinned tab among them, leave *Include pinned tabs* unticked, sort. | The pinned tab has not moved. The unpinned tabs are ordered contiguously in the block after it. | |
| F3 | Open roughly 100 tabs, then sort. | The window sorts; nothing freezes; the extension does not die. | |

### Undo — AC.9

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| F4 | Note the tab order, sort, then right-click → *Undo Last Sort*. | The original order returns. | |
| F5 | Sort again, then immediately right-click. | *Undo Last Sort* is enabled. Switch tabs, open a new tab, then right-click. It is now disabled and choosing it does nothing. | |
| F6 | Sort, then reload the extension from `about:debugging`, then right-click. | *Undo Last Sort* is disabled: the snapshot lives in memory and does not survive the worker restart. | |

### Group to window — AC.4, AC.5

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| F7 | Right-click a tab on a multi-label domain (e.g. `a.b.example.com`). | *Group Tabs to Window* offers masks `*.a.b.example.com`, `*.b.example.com`, `*.example.com`, `*.com` in that order, with counts. | |
| F8 | Choose the broadest mask. | Tabs matching it are gathered into one window, in sorted order. Page state is not lost: **no tab reloads** (#2). | |
| F9 | With `example.com` tabs open in two windows and the active tab in one of them, right-click. | The mask offers *From This Window Only* and *From All Windows*, each with a count. | |
| F10 | Right-click a *background* tab on a different domain from the active one. | **Known limitation:** the masks offered are the active tab's. The grouping applies to the tabs you choose, not the clicked tab. Confirm the menu is at least coherent and does not throw. | |
| F11 | Untick *Enable the group tabs to window context menu*, then right-click. | The root item is disabled. Re-tick it in the options page; the menu is live again without a reload. | |

### Pinned tabs — AC.5, #17

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| F12 | Untick *Include pinned tabs*, sort. | Pinned tabs stay exactly where they are. | |
| F13 | Tick *Include pinned tabs*, sort. | Pinned tabs take part in the order and stay pinned. | |
| F14 | Tick *Include pinned tabs*, group a mask containing a pinned tab into a new window. | The tab arrives in the new window **still pinned**. | |
| F15 | Untick, group a mask containing a pinned tab. | The pinned tab is left behind in the original window. | |

### Dismiss to bookmarks — AC.7, AC.8, AC.10

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| F16 | On a fresh profile, before granting anything, right-click. | *Dismiss Tabs to Bookmarks* is present but disabled. Choosing it opens the options page. | |
| F17 | On the options page, press *Grant bookmark access*. | The browser shows a permission prompt naming bookmarks. Grant it; the mapping table appears. | |
| F18 | Add a mapping from `example.com` to a folder, then dismiss that domain. | Its tabs are filed into that folder and closed. Other domains' tabs are untouched. | |
| F19 | Dismiss the same URLs again (reopen them first). | No duplicate bookmarks are created. | |
| F20 | Open the same URL in three tabs, dismiss them. | One bookmark; three tabs closed. | |
| F21 | Delete the mapped folder in the bookmark manager, then reopen the options page. | The row shows `[missing]`. The context menu no longer offers that domain. Nothing was silently recreated. | |
| F22 | With mappings for two or more domains open in one window, use *Sweep All Mapped Tabs*. | Every mapped domain's tabs are filed and closed; unmapped tabs survive. | |
| F23 | Revoke bookmark access in the extension's settings, then right-click. | The dismiss entry is disabled again, and the options page offers the grant button rather than the table. | |

### The menus survive a disable/reenable

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| F24 | In `about:addons`, disable the extension, then enable it. Right-click a tab. | The menus are present. (Firefox is known to lose menus created only on install; the skeleton is therefore also created on startup.) | |
| F25 | With the extension disabled, check that no stray menus remain from a previous session. | None. | |

## Chromium

Install `dist/w3x-taborder-<version>-chrome.zip` unpacked via
`chrome://extensions` in Developer mode.

| # | Step | Expected | Result |
| --- | --- | --- | --- |
| C1 | Fresh install. Check the extension's details. | No bookmark permission requested. Three permissions: tabs, storage, contextMenus. | |
| C2 | Sort a window as in F1. | Same order as Firefox. | |
| C3 | Right-click a tab (Chromium 150 or better). | The menus appear in the tab context. | |
| C4 | Right-click the toolbar button (Chromium below 150, if you have one). | The menus appear in the action context, and nothing has broken at install. | |
| C5 | Grant bookmark access from the options page, map a domain, dismiss. | Tabs are filed and closed. *This is the one place the optional-bookmark behaviour is only community-verified; if the prompt or the request fails, that is the signal to make `bookmarks` a required permission and say so in the README.* | |
| C6 | Let the service worker go idle (wait about 30 seconds on a fresh profile), then right-click a tab. | Menus are present and work. Chrome persists menu items across service-worker restarts; creation is idempotent by explicit id. | |
| C7 | Sort, let the worker idle until it is torn down, then right-click. | *Undo Last Sort* is disabled, since the snapshot died with the worker. | |

## Reporting

Fill in the Result column and note the browser version at the top. Any
`fail` is a bug report, with the step number.
