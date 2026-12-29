# Tabs in domain order FFS

Order Tabs by Domain is a WebExtension that puts a window's tabs in a
sensible order, and gives you somewhere to put tabs you are done with.
It runs in Firefox and in Chrome and its descendants from one code
base.

## What it does

**Sort by domain.** Click the toolbar button. The current window's
tabs are ordered by scheme, then by domain with the labels read
back-to-front, then by path, with the most recently used tab first
where two URLs are otherwise equal. Pinned tabs come first when they
take part at all; see *Pinned tabs* below.

**Group tabs to a window.** Right-click a tab and use *Group Tabs to
Window*. A submenu is offered for each successively broader domain mask
around the active tab — for `foobar.dildo.biz` those are
`*.foobar.dildo.biz`, `*.dildo.biz` and `*.biz` — showing how many tabs
each mask covers. Choosing one gathers those tabs into a single window.
Where tabs of that mask live in your current window as well as
elsewhere, you are offered the choice of taking only this window's or
all windows'. A mask whose tabs are already all present and in order is
not offered, because choosing it would do nothing.

**Dismiss tabs to bookmarks.** Right-click a tab and use *Dismiss Tabs
to Bookmarks* to file a domain's tabs under a bookmark folder and close
them. One entry is offered per mapped domain that has tabs in the
current window, with a sweep entry when more than one does. URLs
already present in the target folder are not filed again, and the same
URL appearing on several tabs is filed once. Each tab is bookmarked
before it is closed, so a failure partway through leaves the rest of
your tabs open rather than losing them.

**Undo the last sort.** *Undo Last Sort* restores the order the window
was in before the most recent sort. It is offered only when there is
something to undo.

## Pinned tabs

By default pinned tabs take no part in sorting or grouping: they stay
where you put them and the unpinned tabs are ordered in the block after
them. Tick *Include pinned tabs* on the options page and they take part
like any other tab.

When they move to another window they are re-pinned afterwards. Pin
state is per-window in both browsers, so a tab moved between windows
comes back unpinned; the extension re-pins it. This is a workaround for
[Firefox bug 1505014](https://bugzilla.mozilla.org/show_bug.cgi?id=1505014)
and [Chromium issue 380088806](https://issues.chromium.org/issues/380088806).

## Permissions, and why

The extension asks for three permissions at install, and one more only
if you want the bookmark feature.

| Permission | Why |
| --- | --- |
| `tabs` | Reading each tab's URL is the whole point: sorting by domain needs the domain. It is also what lets tabs be moved and closed. |
| `storage` | Remembering the two checkboxes and your domain-to-folder mapping. `storage.sync` is used so the settings follow you between your own browsers, not to send anything anywhere. |
| `contextMenus` | The *Group Tabs to Window* and *Dismiss Tabs to Bookmarks* menus. This is the one menu permission string both browsers accept; Firefox exposes its menus API under this name too. |

| Optional permission | Why |
| --- | --- |
| `bookmarks` | Filing dismissed tabs. **Nothing is requested at install.** The options page asks for it only when you press *Grant bookmark access*, and the text beside that button says what it is for and what it is not. Filing tabs into your bookmarks is the only thing the extension does with access, and it never reads, edits or deletes a bookmark this feature did not create. You can revoke it from your browser's extension settings at any time. |

Two permissions were dropped in the move to a single code base. `menus`
was redundant with `contextMenus`. `webNavigation` was an unused
leftover from an earlier Chrome attempt and nothing ever consulted it.

## Requirements

- **Firefox 128 or better.** The manifest carries a `service_worker` key
  alongside the traditional `background.scripts`, which is how one
  manifest serves both browsers. Firefox ignores the former and runs
  the latter. The floor is 128 rather than the lower bound Firefox would
  tolerate for that, because the manifest also declares
  `data_collection_permissions` (below), and Firefox 127 and earlier
  **reject** a manifest carrying that key rather than ignoring it. 128 is
  also Mozilla's own recommendation for that pairing.

  Note that Firefox forks lag their upstream base: a Waterfox release
  built on Firefox 115 cannot run this build, regardless of the Waterfox
  version number, because 115 is below the floor.
- **Chromium 150 or better** for the complete experience, though older
  versions load and work with one limitation below.

### Why `data_collection_permissions` says `none`

Add-on Marketplace requires new extensions to declare what data they
collect. This one collects nothing: it has no network code at all, makes
no requests, and has no account or analytics. The optional `bookmarks`
permission exists so that tabs you ask to dismiss can be filed into a
folder you chose — it is not a channel for anything to leave your
machine. `"required": ["none"]` is therefore the honest declaration, not
a shortcut.

`web-ext lint` will still warn that the key is unsupported by the
declared minimum version (it needs 140 to be *recognised*). That warning
is expected and harmless: the key is inert below 140, and the floor of
128 is what keeps Firefox 128–139 working at all.

### The Chromium 150 floor, and what happens below it

Right-clicking a *tab* to reach a context menu needs the `tab` context
type, which Chromium only accepted in M150. Passing `"tab"` on anything
older throws and breaks menu creation outright. The extension therefore
checks for the context type at startup and, when it is absent, creates
its menus in the `action` context instead: you reach them by
right-clicking the toolbar button rather than a tab. Everything else
works the same way; only where you find the menu changes.

### One thing that behaves differently from the old Firefox build

The old build computed its submenus at the moment you opened the
context menu, so they described the tab you right-clicked. Neither
browser's menu API gives the extension a hook at that moment any more
— Chrome never had one — so the menus are now computed from the
**active tab** and rebuilt when you switch tabs or when tabs come and
go. If you right-click a background tab, the domain masks offered are
the active tab's, not the clicked tab's. The action taken still applies
to the clicked tab where the browser reports it.

## Installing from a package

Build the packages (see *Development*), then:

- **Firefox**: `about:debugging` → *This Firefox* → *Load Temporary
  Add-on* → pick `dist/w3x-taborder-<version>-firefox.zip`. For a
  permanent install the package has to be signed; sideloading unsigned
  builds is deliberately awkward in Firefox.
- **Chrome**: unzip `dist/w3x-taborder-<version>-chrome.zip` somewhere
  permanent, then `chrome://extensions` → enable *Developer mode* →
  *Load unpacked* → pick that directory. Chrome will not load a zip
  directly.

## Development

Node 20 or better; pnpm for the one dev dependency.

```sh
pnpm install
pnpm test                  # node --test, no browser needed
pnpm build                 # both packages into dist/
pnpm build -- --target chrome
```

The source is a handful of native ES modules with no bundler and no
runtime dependencies. `manifest.json` is the single source manifest;
`scripts/targets.json` lists the files that go into a package and the
per-target manifest overlay, so the Firefox package keeps
`browser_specific_settings` and the Chrome package drops it. Adding a
target is a config change.

Packages are byte-identical across rebuilds: members are written in
sorted order with a fixed timestamp, and `test/build.test.js` asserts
it. `dist/` is generated and untracked.

### Layout

| Path | What it is |
| --- | --- |
| `manifest.json` | The source manifest, MV3, both engines. |
| `background.js` | The adapter: wires browser events to the modules, owns the live index and the undo state. |
| `lib/uri.js` | URL normalization and the comparators. |
| `lib/sort.js` | The tab order, the move plan, and the undo snapshot. |
| `lib/domain-index.js` | Scheme → domain-label-stack → tabs. What replaces `menus.onShown`. |
| `lib/menus.js` | The menu description, built from the index. |
| `lib/actions.js` | Sorting, grouping, undo. Takes its browser API as an argument. |
| `lib/dismiss.js` | Bookmarking, deduplication, sweeping, folder walks. |
| `options.html`, `options.js` | The control panel. |
| `scripts/build.mjs` | The package builder. |
| `scripts/smoke.mjs` | Loads the built Chrome package in a real Chromium. |
| `MANUAL-CHECKS.md` | The browser-level checks to run by hand, and their results. |

Everything in `lib/` is pure or takes an injected API, which is what
makes `node --test` able to cover the decisions without a browser. The
adapters in the tests implement only the calls the extension actually
makes, so reaching for something else — a stray `tabs.reload`, say —
fails loudly.

## Testing the browser-level behaviour

`pnpm test` covers the logic. `node scripts/smoke.mjs` covers "does it
load in Chromium". Anything genuinely visual or gesture-driven is
listed in `MANUAL-CHECKS.md`, because no Firefox exists in the
environment this was developed in.

## Licence

[Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0).
