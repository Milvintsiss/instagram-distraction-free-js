# Instagram Distraction Free (search kept)

A userscript that strips everything built for endless scrolling out of Instagram on the web, while keeping what is
actually useful: search, the feed of accounts you follow, and your messages.

**Works on desktop and mobile**, in the browser:

|                    | Computer                                                     | iPhone / iPad                 |
| ------------------ | ------------------------------------------------------------ | ----------------------------- |
| Browser            | Firefox, or a Chromium browser (Chrome, Edge, Brave, Opera…) | Safari                        |
| Userscript manager | Tampermonkey                                                 | Userscripts (free, App Store) |
| Tested             | Firefox and Chromium                                         | iPhone, iOS 26                |

The features below apply on both; on a phone, the panel and the reel lock are adapted to touch. Android has not been
tested. See [Installation](#installation) and [Compatibility](#compatibility).

This is a fork of [Instagram Distraction Free](https://github.com/LukasWestholt/instagram-distraction-free-js) by Lukas
Westholt (v2.2). The original script does most of the work (data-level filtering of ads and suggestions, settings,
various protections); this fork changes how Explore and Reels behave, and fixes several bugs.

## What it does

By default:

- **Following feed only**: the home page and the Home button open the "Following" feed, without ads or suggested posts.
- **No reposts of strangers**: a post that someone you follow reposted is removed when you don't follow its author
  ("Hide Reposts (unfollowed authors only)", right below "Remove Suggested" in the panel). What was observed: in the
  "For you" feed, Instagram sends these posts as suggestions, which "Remove Suggested" already removes; in the
  "Following" feed, none showed up in 100 posts. The option also removes any that Instagram would send another way.
  Turning "Remove Suggested" on also turns "Hide Reposts" on; turning it off leaves "Hide Reposts" as it is. Collabs
  where you follow one of the co-authors stay visible (the original "Filter Collab / Partnership Posts" option removes
  all of them).
- **Search kept, Explore emptied**: the magnifier opens the Explore page, but only the search bar remains; the
  recommendation grid is hidden and its videos are paused.
- **No Reels tab**: the button disappears from the menu, and the Reels page and "audio" pages redirect to the feed.
- **An opened reel stays alone**: a reel opened from the feed or from a DM is shown, but you cannot scroll to the next
  ones (wheel, touch, keyboard, arrows); the close button stays available. The up/down arrows are hidden in the English
  UI (verified) and should be in the French UI; in other languages they stay visible but do not change the reel. The
  next reels cannot be reached with the keyboard either. On a phone (or a browser's mobile mode), swiping up or down on
  the reel does nothing; a tap still turns the sound on or off.
- **Post limit**: after 30 distinct posts from the home feed, a screen asks you to stop. It offers "Messages" and
  "Search", which keep the count, or "Keep scrolling anyway", which resets it. The count is per tab: reloading the page
  (which the Home button does) does not reset it, and a post seen again while scrolling back is not counted twice. Posts
  opened from a profile or a search, and grids (search, hashtags, profiles), are not counted. The number is set in the
  panel, and 0 turns the limit off.
- **Messages untouched**: DMs work normally; blocking read receipts is available but off by default.

The other options of the original script are still in the **IG Clean** panel (button at the bottom left on a computer,
at the bottom right above the tab bar on a phone); they are described in the
[original README](https://github.com/LukasWestholt/instagram-distraction-free-js#configuration-options). For Explore and
Reels, the behaviour described here applies, not the one in the original README.

## Differences from the original script (v2.2)

| Topic                          | Original v2.2                                       | This fork                                 |
| ------------------------------ | --------------------------------------------------- | ----------------------------------------- |
| Explore                        | Redirected to the feed, link hidden: no more search | Grid hidden, search kept                  |
| Opened reel                    | Full Reels player (or redirect on page load)        | Reel alone, scrolling blocked             |
| `/reels/audio/` pages          | Redirected on page load only                        | Also redirected during in-app navigation  |
| Home button                    | Opens "For you"                                     | Opens "Following"                         |
| Reposts by accounts you follow | Shown                                               | Removed if you don't follow the author    |
| Post limit                     | 0 (off); posts missed or counted twice              | 30 distinct posts, count kept for the tab |
| Cookie banner                  | Clicks any "Decline" button on the page             | Only inside the cookie dialog             |
| Health-check script            | Included                                            | Removed                                   |

Other fixes:

- a post opened from the profile of an account you don't follow is no longer blurred by "Blur Suggested" (the "Follow"
  button in its header was mistaken for a suggestion): this fallback now only applies to the home feed;
- the console "Stop!" warning, which protects against copy-paste code scams, is no longer hidden by default (the option
  is still in the panel);
- hiding the Reels button can no longer hide, by mistake, the block that also holds Messages and Explore;
- the script only runs on `www.instagram.com`, and no longer inside Instagram posts embedded in other sites;
- an error while scanning the page no longer stops filtering for the rest of the visit;
- blocked pages redirect to the "Following" feed in a single step.

## Installation

1. **Uninstall the original script first** if it is installed: both share the same settings, and the original redirects
   Explore, which removes search.
2. Install a userscript manager:
    - **Computer**: [Tampermonkey](https://www.tampermonkey.net/) (Chrome, Firefox, Edge, Safari). On Chrome or Edge 138
      and later, then turn on "Allow User Scripts" in the extension's details (right-click the Tampermonkey icon,
      "Manage extension"); on older versions, turn on developer mode on the extensions page.
      [Violentmonkey](https://violentmonkey.github.io/) should work too, but has not been tested.
    - **iPhone or iPad**: [Userscripts](https://github.com/quoid/userscripts) from the App Store. Open the app once and
      choose a folder for the scripts, then in Settings › Apps › Safari › Extensions turn Userscripts on and allow it on
      `instagram.com` ("Always Allow").
3. Open
   **[Install the script](https://raw.githubusercontent.com/Milvintsiss/instagram-distraction-free-js/main/instagram_distraction_free.user.js)**:
   Tampermonkey shows its install dialog. In Safari on iOS, tap the extensions button in the address bar, then
   Userscripts, then Install. Updates then arrive from this repository (Userscripts: its "Show updates" button, or its
   automatic check).

## Compatibility

- **Verified on a computer**: Instagram on the web, Firefox and Chromium with Tampermonkey, English UI (December 2026).
  The features specific to this fork were tested one by one on the live site; the rest comes from the original script.
- **Manager**: tested with Tampermonkey. Violentmonkey should work the same way; if ads or suggestions come back, the
  data filters are not reaching the page (see the console line below).
- **iPhone, Safari with Userscripts** (iOS 26, December 2026): the script runs on every page load, and the data filters
  work. Verified: ads removed from the feed data, Reels tab hidden in the bottom bar, search page reduced to its search
  box (also while leaving it), "Use the app" bar hidden, settings button above the bottom bar. An opened reel
  (`/reels/<id>/`) stays alone: swipes do nothing, a tap still toggles the sound, and the settings button moves to the
  top right so it does not cover the reel's buttons. Known leftovers: the "Use the app" bar can show for a moment after
  moving to another page, and the settings button can cover a feed video's sound button while scrolling.
- **How the script reaches the page**: its data filters must patch Instagram's own `JSON.parse` and `fetch`.
  Tampermonkey (`@grant none`) runs the script in the page. Userscripts runs it in an isolated world
  (`@inject-into content`, which avoids a race in its CSP fallback that kept the script from starting at all); the
  script then adds its filters to the page as a `blob:` script, which Instagram's security policy allows. The console
  then shows `Data filters added to the page`.
- Instagram changes its page often: a selector can break at any time. Please report it in the
  [issues](https://github.com/Milvintsiss/instagram-distraction-free-js/issues).

## Privacy and security

The script makes no network request of its own, loads no external code, and reads no cookies, passwords or tokens. When
the manager runs it in an isolated world (Userscripts), it adds its own filter code to the page as a `blob:` script: the
same code, built in the browser, nothing downloaded. It only runs on `www.instagram.com` (not inside posts embedded in
other sites), with no special permissions (`@grant none`). It blocks some of Instagram's requests (error reports, usage
telemetry, and read receipts if the option is on) and removes ads and suggestions from the feed data before they are
displayed. It automatically declines optional cookies when Instagram shows its cookie dialog. Its settings are stored in
Instagram's `localStorage`, and the list of posts already counted for the limit in the tab's `sessionStorage`.

## Development

```sh
npm ci
npm run lint
npm run format:check
```

No build step: `instagram_distraction_free.user.js` is the installed script. Bump `@version` and `LOG_PREFIX` together
for every release.

## Credits and license

- Original script: [Instagram Distraction Free](https://github.com/LukasWestholt/instagram-distraction-free-js), © 2026
  Lukas Westholt, MIT license.
- Explore grid selectors adapted from [instagram-feed-blocker](https://github.com/shbernal/instagram-feed-blocker), ©
  2026 shbernal, MIT license (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
- This fork: © 2026 Milvintsiss, MIT license ([LICENSE](LICENSE)).

This project is not affiliated with Instagram or Meta.
