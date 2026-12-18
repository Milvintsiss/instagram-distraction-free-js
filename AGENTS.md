# AGENTS.md

This file provides guidance to AI coding agents working with code in this repository.

## What this is

A fork of LukasWestholt/instagram-distraction-free-js (v2.2): one standalone userscript (Tampermonkey on desktop,
Userscripts in Safari on iOS), no build step, no bundler.

- `instagram_distraction_free.user.js` — strips ads/suggested content from Instagram, removes dark patterns (read
  receipts, notification nags, autoplay sound, etc.), and provides a settings UI. This fork keeps search (Explore is
  reduced to its search box instead of being redirected), locks an opened reel so the player cannot advance, sends the
  Home button to the Following feed, and enables a 30-post session limit by default.

The upstream health-check script was removed from the fork (it filed reports against upstream's repository).

The file is a self-contained IIFE with a `// ==UserScript==` metadata header; there is nothing to compile. Users install
it directly via the raw GitHub URL of this fork (see `@updateURL`/`@downloadURL` in the header and the README).

## Commands

```fish
npm run lint          # eslint .
npm run lint:fix       # eslint . --fix
npm run format         # prettier --write .
npm run format:check   # prettier --check .
```

No test suite exists. Verification is manual: load the script in Tampermonkey and check behavior against instagram.com;
for iOS, in Safari with Userscripts on a real iPhone (Safari Web Inspector shows the console).

- Formatting: 120-char line width (also enforced on Markdown, per `eslint.config.mjs` and `.prettierrc`), single quotes,
  4-space indent, trailing commas es5.
- `eslint.config.mjs` scopes browser + Tampermonkey (`GM_*`, `unsafeWindow`) globals to `*.user.js` files only.
  `no-console` is intentionally off (heavy logging is part of the design — see below).

## Architecture: `instagram_distraction_free.user.js`

The script runs at `document-start` and layers several independent mechanisms, in this rough order (see the
`// === SECTION ===` banner comments in the file for exact boundaries):

1. **Config** — a single `DEFAULT_CONFIG` object of boolean/number toggles, merged with whatever's in
   `localStorage['ig_clean_config']` (`{ ...DEFAULT_CONFIG, ...stored }`, so new keys pick up defaults for existing
   users). A changed default for an _existing_ key needs a migration: the stored config carries `_v` (`CONFIG_VERSION`);
   version 2 turns an upstream `sessionPostLimit` of 0 into the new default, version 3 turns `suppressSelfXSSWarning`
   off (upstream saved it on with every config). All feature branches downstream gate on `config.<key>`.
2. **Page-world data layer** (`dataLayer()`) — items 3, 4 and the history hooks of item 10 live in one self-contained
   function (no outer variables: it is also sent to the page as source text). It must patch the _page's_ objects. The
   header declares `@inject-into content`, so Userscripts runs the script in an isolated world (its default `auto` mode
   tries an inline page script, which Instagram's CSP blocks, then falls back on a `securitypolicyviolation` listener
   that another extension's violation can use up first: the script then never ran). The script calls `dataLayer()` in
   its own world, then adds the same function to the page as a `blob:` script (Instagram's CSP allows `blob:`). A
   `Symbol.for('ig-clean-data-layer')` marker on `window` makes it run once per world: under Tampermonkey
   (`@grant none`, page world) the synchronous call installs the hooks before Instagram's bundle and the blob copy does
   nothing; in an isolated world the blob copy installs them in the page and logs "Data filters added to the page". The
   blob script runs asynchronously, so the DOM blur fallback covers anything Instagram parses before it. Config reaches
   the page copy as JSON in the source text; navigation reaches the content world as an `ig-clean-navigate` event on
   `window` (events cross worlds, functions do not).
    - **Early intercepts** — patches `Notification.requestPermission` and `console.log` before Instagram's own bundle
      runs, since both must be overridden before the app initializes.
3. **Fetch/XHR interceptor** — a _single_ wrapper around `window.fetch`/`XMLHttpRequest` handles all request-level
   blocking (error reports, client-event telemetry, DM read-receipt mutations) rather than chaining multiple independent
   hooks. DM read receipts are matched by the `X-FB-Friendly-Name` request header, not `doc_id`, because `doc_id`
   changes on every Instagram deploy and the friendly name doesn't.
4. **JSON data filtering (the core mechanism)** — `JSON.parse` and `Response.prototype.json` are both monkey-patched to
   run every parsed payload through `cleanFeedData()`. This is why ads/suggested posts disappear before React ever
   renders them, instead of flashing and then being hidden. `cleanFeedData()`:
    - calls `deepCleanFeedData()`, which walks known envelopes (`data`, `result`, `require`, `__bbox`) and filters any
      timeline connection or injected ad units it finds at any of them (like/view counts are nulled per post in
      `filterEdges()` when `hideLikeCounts` is on),
    - then looks for known feed shapes by exact path (`xdt_api__v1__feed__timeline__connection.edges`,
      `result.data....`, `xdt_injected_story_units.ad_media_items`, `end_of_feed_demarcator` groups, etc.) and runs
      `filterEdges()` / `filterFeedItems()` against each.
    - Instagram exposes the _same_ timeline connection under several different response envelopes (direct feed load,
      pagination, preloaded/SSR data, GraphQL `result.data`), so `cleanFeedData()` checks each envelope shape
      independently rather than assuming one canonical path. When adding a new filter rule, it usually needs to be
      applied at each of these call sites, not just one.
    - Detection signals used in `filterEdges`/`filterFeedItems`: `node.ad` / `is_sponsored` (sponsored),
      `node.suggested_users` / `node.explore_story` (suggested), `coauthor_producers` (collab),
      `ai_label_info.gen_ai_detection_method` (AI content), `add_yours` sticker metadata (chain posts), and a
      `REPOSTED_BY` entry in `media.floating_context_items` (of `node.media`, or of `node.explore_story.media` in the
      "For you" feed) with `media.user.friendship_status.following === false` and no followed co-author (repost of an
      unfollowed account, `hideFriendReposts`).
5. **Settings UI** (`createSettingsUI`, `openModal`) — builds the "IG Clean" button and its panel (desktop modal vs.
   mobile bottom sheet, based on the module-level `isMobile` check). Each toggle registers a setter; `LINKED_TOGGLES`
   makes a user switch on one key turn the linked keys on too (enable-only: turning `removeSuggested` on turns
   `hideFriendReposts` on; turning it off changes nothing else). Writes back to `config`/`saveConfig()` on change; most
   toggles require the "Close & Reload" action to take effect since they gate code paths set up at script init.
6. **CSS styles** — a single injected stylesheet holds all the blur/hide fallback rules, keyed off classes/attributes
   the DOM feature functions and blur fallback toggle.
7. **DOM feature functions** (`runDomFeatures` and friends: `muteVideos`, `autoDismissCookieBanner`,
   `hideNewPostsBanner`, `hideDownloadAppBanner`, `hideBoostButtons`, `hideStoriesBar`, ...) — each takes a `root`
   element and is re-run by the observers below whenever new content is injected, since Instagram is a SPA that mutates
   the DOM continuously rather than doing full page loads.
8. **Visual blur fallback** (`processArticle`, `blurArticle`, `scanForAdsInDOM`, `hideSuggestedProfileCards`) — a
   CSS-based safety net for content that slips past the JSON-layer filter (mainly pre-rendered/SSR content on first
   paint, before any fetch/JSON.parse call has happened for the script to intercept). The DOM-based sponsored/ suggested
   label matching supports 17+ languages (see the multilingual label list — required because Instagram localizes
   "Sponsored"/"Suggested for you" per account language).
9. **Startup scans + `MutationObserver`s** — apply the DOM feature functions and blur fallback to content already on the
   page, then keep re-applying them as Instagram's SPA renders more. The feed observer collects added nodes across
   callbacks and processes them in one 500 ms batch; page-wide checks (`runPageFeatures`: Explore grid videos, reel
   player lock) run once per batch, never once per node.
10. **SPA navigation hook** — `pushState`/`replaceState` are hooked in the data layer (which announces them with the
    `ig-clean-navigate` event), `popstate` is listened to (plus a 500 ms URL check and a check that the observed
    `<main>` is still the page's, as safety nets; calls that leave the URL unchanged are ignored) to update the Explore
    route attribute, redirect blocked paths (`/reels/`, `/reels/audio/…`, `/explore/people/…`) and re-scan the DOM. The
    Following-feed redirect only runs on a full load: in-app, the Home links (`a[href="/"]`) are intercepted on click
    instead, because Instagram also sets `/` when a reel overlay closes while the Following feed stays on screen.
11. **Explore** — `/explore/` holds the search box, the tabs and the recommendation grid. A `data-ig-clean-explore`
    attribute on `<html>` (set only on `/explore/` itself) scopes CSS that hides every `main > div > div` slot holding
    the tabs or post/reel links but no `<input>` (selectors adapted from shbernal/instagram-feed-blocker, MIT).
12. **Reel lock** (`lockReels`) — on `/reels/<id>/`, the player is the nearest ancestor of a `<video>` with a vertical
    scroll-snap and scrollable overflow. It gets `data-ig-clean-reel-lock` (overflow hidden), its navigation toolbar is
    hidden (English/French labels), paging keys aimed at it are swallowed (not with modifiers, nor inside a list that
    scrolls on its own), and a scroll listener pins the item in view. Until the user's first input (wheel, touch,
    pointer, key; 5 s at most) the listener follows Instagram's own scroll to the opened reel instead of undoing it;
    after that, any scroll is undone (numeric fallback when Instagram replaces the node) and the other items are made
    `inert`, so Tab or a screen reader cannot reach the next reels' controls. The page itself (`html`, `body`) is never
    locked. Instagram may replaceState the URL to the next reel when the player advances, so nothing relies on the URL;
    the player unmounts on close, so a lock is never re-anchored. Mobile web (iOS Safari, a browser's mobile mode) has
    another player: a fixed list with `touch-action: none` whose items Instagram moves with transforms from its own
    pointer/touch/mouse drag handler, so `findReelScroller` also accepts that and overflow changes nothing. There, while
    a press that started on the locked player lasts, every move is swallowed in the capture phase; the release must go
    through (without it Instagram keeps the reel paused as if held), and only the click that ends a swipe is swallowed.
    Taps (sound on/off) still work. Sliders and lists that scroll on their own keep their drags.
13. **Mobile web layout** (checked on an iPhone, iOS 26, December 2026) — a 50 px tab bar at the bottom holds Home,
    Search, Reels, Messages and Profile; the Reels item is hidden through the same `span.html-span` parent as the
    desktop sidebar. The "Use the app" bar just above it is a fixed `div` (fixed by a class: `hideDownloadAppBanner`
    checks the computed position). The settings button sits 66 px above the bottom, over the tab bar's top edge; on a
    locked reel (`html:has([data-ig-clean-reel-lock])`) it moves to the top right, off the reel's action column.
    Instagram changes the URL before it swaps the page, so leaving `/explore/` keeps `data-ig-clean-explore` until
    Explore's `<main>` is gone (5 s at most), or the grid would show meanwhile.

Session post limit (`checkSessionLimit`, `showSessionLimitWall`) is a separate concern layered on top of the above: it
counts distinct home-feed posts (`isFeedArticle`: path `/`, not inside a dialog; by shortcode, kept in `sessionStorage`
so a reload does not reset it and a remounted article is not counted twice) and shows a modal wall when
`config.sessionPostLimit` is reached. The wall makes the rest of `<body>` inert, offers Messages and Search (count kept)
or "Keep scrolling anyway" (count reset), and closes when the user leaves the feed (count kept, so the next new feed
post brings it back). The suggested-post DOM fallback (a "Follow" button in an article) also only applies to feed
articles: a post opened from an unfollowed account's profile has the same button.

All logging is prefixed with `LOG_PREFIX` (`[IG-Clean vX.Y.Z]`), which is kept in sync with the `@version` in the
userscript header — bump both together when releasing a change.

## Notes for changes

- The script runs on `https://www.instagram.com/*` only, with `@noframes`: not on other subdomains, not inside Instagram
  embeds on third-party sites.
- Sidebar items (`hideSidebarItems`) are hidden only through the flex item that holds the link alone (`span.html-span`'s
  parent); there is no ancestor-guessing fallback, because a guessed ancestor can be the block that also holds Messages
  and Explore. CSS hides the links themselves regardless.
- Anything that patches Instagram's own objects (`JSON`, `Response`, `fetch`, `XMLHttpRequest`, `history`,
  `Notification`, `console`) belongs in `dataLayer()` and may only use its parameters and globals: it is serialized with
  `Function.prototype.toString` and run again in the page.
- The script must remain a single-file, dependency-free IIFE — there's no bundler, so no imports/npm deps can be used at
  runtime (`devDependencies` are lint/format tooling only).
- When adding a new content filter (sponsored/suggested/collab/AI/etc.), it typically needs three coordinated pieces: a
  `DEFAULT_CONFIG` toggle, a JSON-layer check inside `filterEdges`/`filterFeedItems`/`cleanFeedData`, and a CSS/DOM
  fallback for pre-rendered content — otherwise it'll flash on initial load even when nominally "removed".
- Because Instagram redeploys frequently and changes selectors/field names/`doc_id`s without notice, prefer matching on
  stable signals (structural JSON fields, `aria-label`, `X-FB-Friendly-Name` headers) over anything Instagram generates
  per-build (`doc_id`, hashed class names).
