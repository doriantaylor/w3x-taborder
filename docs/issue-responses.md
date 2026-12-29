# Issue responses

Suggested texts for the issues this work addresses, plus listing copy.
Nothing here has been posted: there is no `gh` in the environment this
was written in, so posting is by hand.

Post them against the branch or release that actually carries the fix.
The fixes for #2, #15 and #17 are structural and land with the MV3
rewrite; #13 and the bookmark work land after it.

---

## #2 — grouping tabs reloads them

> Fixed, and thank you for the report — it was my code.
>
> The old build called `tabs.reload()` on the seed tab just before
> creating the window around it. That call was pointless even when it
> worked: creating a window with `tabId` already carries the tab over.
> It is now gone, and the group-to-window path performs no reloading at
> all.
>
> The test suite now asserts that the grouping path never calls a
> reload method on its tab API, so it cannot come back quietly.

## #17 — pinned tabs get unpinned by group-to-window

> Fixed, in two parts.
>
> First, the preference was doing nothing: *Include pinned tabs* existed
> and appeared in the options page, but the group-to-window queries were
> hard-coded to exclude pinned tabs, so ticking the box changed the menu
> and nothing else. That is honoured now.
>
> Second, and this is what you were actually hitting: pin state does not
> survive a cross-window move in either browser (Firefox bug 1505014,
> Chromium 380088806), so a pinned tab moved into a new window comes
> back unpinned. Tabs are now re-pinned after they land.
>
> With the preference off, pinned tabs are excluded from grouping
> entirely, which remains the default; they stay where you put them.

## #12 — bookmark permission demanded at install with no explanation

> Fair complaint. Bookmark access is now an optional permission: a
> fresh install requests only tabs, storage and contextMenus, and never
> touches your bookmarks unless you ask it to.
>
> It is requested from a button on the options page, from a real user
> gesture, next to text that says what the permission is for: filing
> tabs you dismiss into a bookmark folder you choose, and nothing else.
> The extension never reads, edits or deletes a bookmark that feature
> did not create. You can revoke the permission from your browser's
> extension settings at any time, and the feature degrades to disabled
> rather than broken.

## #13 — no way to undo a sort

> There is now an *Undo Last Sort* context menu item. It restores the
> order the window was in before the most recent sort, and is offered
> only when there is something to undo.
>
> Two limits worth stating up front, because they are deliberate rather
> than oversights. It is one-shot: after you undo, there is no redo, and
> a second sort replaces the snapshot rather than stacking on it. And
> the snapshot lives in memory, so after the background worker or the
> browser restarts there is nothing to undo and the menu item is
> correctly disabled.

## #15 — extension dies on windows with a lot of tabs

> Reworked, but please read the version note before retesting, because
> the build may not run on the browser you were testing with.
>
> The build now needs Firefox 128 or better. Two things set that floor.
> One manifest serves both Firefox and Chrome, so it declares a service
> worker alongside the background scripts; Firefox ignores the service
> worker and runs the scripts, and 121 is the oldest that tolerates the
> pairing. The manifest also has to carry Firefox's new
> `data_collection_permissions` declaration, which AMO requires and
> which Firefox 127 and below reject outright. 128 is the lowest version
> satisfying both, and it is Mozilla's own recommendation.
>
> That matters for you because Waterfox G6 is historically based on
> Firefox 115, which is below the floor — in that case no build of this
> extension can run there until Waterfox rebases, and the failure you
> would see is the extension not starting at all, not the tab-count
> problem. **Could you check which Firefox engine your Waterfox build is
> based on?** `about:support` gives the version.
>
> On the actual bug: the old code sniffed function arity to decide
> whether an API took a callback or returned a promise
> (`if (browser.tabs.move.length == 1)`), which is the sort of thing
> that holds on one engine and quietly does the wrong thing on another.
> All of that is gone; the extension is promise-only, which both engines
> support. Separately, sorting no longer hands `tabs.move` an array of
> ids, which Chrome mishandles (Chromium 336984026) and which does not
> cross a pinned/unpinned boundary cleanly; a sort is now a sequence of
> single moves in descending target-index order. A 600-tab window is
> covered by a test.
>
> If you can retest on Firefox 128 or better, I would like to know
> whether it still misbehaves at that count.

## #11 — insertAfterCurrent

> Attempted to reproduce this against the current build and could not:
> the behaviour described does not occur. Rather than leave it open
> indefinitely, I am closing it as stale. If you still see it on a
> current version, reopen with the steps and your browser version and I
> will take another run at it.

## #7

> Fixed — thank you for taking the time to report it.

## #18 — alternate sort orders

> Not adopted, by choice rather than by oversight: I looked at the fork
> and the additional orders are not something I want to maintain here.
> It is linked for anyone who does; the comparators are now isolated in
> `lib/uri.js` and `lib/sort.js`, so an alternate order is a small local
> change for anyone who wants to carry it.

---

## Suggested listing copy

**Summary (under 132 characters):**

> Order tabs by domain, group a domain's tabs into a window, and dismiss
> tabs into bookmark folders.

**Description:**

> Order Tabs by Domain puts your tabs in the order you actually look
> for them.
>
> **Sort by domain.** Click the toolbar button and the window is
> ordered by scheme, then domain read from the top level down, then
> path, with the most recently used tab first. Subdomains cluster with
> their parents, so every `example.com` page sits together however
> deep the subdomain goes. Pinned tabs stay put unless you say
> otherwise.
>
> **Group tabs to a window.** Right-click a tab and pick how broad a
> slice of the domain you want: `*.dildo.biz`, or `*.biz`, or just the
> exact subdomain. The tabs are gathered into one window, with a choice
> of this window's or all windows' tabs. Nothing reloads.
>
> **Dismiss tabs to bookmarks.** Map a domain to a bookmark folder once,
> and files that domain's tabs away with a single menu choice — closing
> them as it goes. Nothing already in the folder is filed twice, and
> every tab is bookmarked before it is closed, so a failure never loses
> one. Bookmark access is optional and requested only when you ask for
> it, from a button that explains what it is for.
>
> **Undo the last sort.** One menu item, if you clicked the button by
> mistake.
>
> No tracking, no network access, no account. Settings sync with your
> browser profile and go nowhere else.
>
> Requires Firefox 128 or better, or Chromium 150 or better for the
> full context menu experience (older Chromium works, with the menus on
> the toolbar button instead).
