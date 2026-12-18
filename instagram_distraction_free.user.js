// ==UserScript==
// @name         Instagram Distraction Free (search kept)
// @namespace    https://github.com/Milvintsiss/instagram-distraction-free-js
// @version      2.5.1
// @description  Following feed without ads, suggestions or reposts of unfollowed accounts, Explore reduced to its search box, no Reels tab, an opened reel stays alone, post limit per session.
// @author       Milvintsiss (fork of Lukas Westholt's Instagram Distraction Free v2.2)
// @license      MIT
// @homepageURL  https://github.com/Milvintsiss/instagram-distraction-free-js
// @supportURL   https://github.com/Milvintsiss/instagram-distraction-free-js/issues
// @updateURL    https://raw.githubusercontent.com/Milvintsiss/instagram-distraction-free-js/main/instagram_distraction_free.user.js
// @downloadURL  https://raw.githubusercontent.com/Milvintsiss/instagram-distraction-free-js/main/instagram_distraction_free.user.js
// @match        https://www.instagram.com/*
// @noframes
// @run-at       document-start
// @inject-into  content
// @grant        none
// ==/UserScript==

// MIT License
//
// Copyright (c) 2026 Lukas Westholt (Instagram Distraction Free, up to v2.2)
// Copyright (c) 2026 Milvintsiss (this fork, from v2.4.0)
// Explore grid selectors adapted from instagram-feed-blocker, Copyright (c) 2026 shbernal,
// under the same license.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software
// and associated documentation files (the "Software"), to deal in the Software without
// restriction, including without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
// Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
// BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

(function () {
    'use strict';

    const LOG_PREFIX = '[IG-Clean v2.5.1]';

    console.log(`${LOG_PREFIX} initialized.`);

    const isMobile = navigator.maxTouchPoints > 0 || 'ontouchstart' in window;

    // === CONFIGURATION ===
    const DEFAULT_CONFIG = {
        // Sponsored
        removeSponsored: true,
        blurSponsored: true,
        // Suggested
        removeSuggested: true,
        blurSuggested: true,
        // Navigation
        redirectToFollowing: true,
        disableExplore: true,
        disableReels: true,
        lockReels: true,
        hideThreadsNav: true,
        // Feed content
        hideNewPostsBanner: true,
        filterCollabPosts: false,
        hideFriendReposts: true,
        filterAiContent: false,
        filterAddYours: false,
        // Interface
        hideDownloadAppBanner: true,
        hideBoostButtons: false,
        hideTabTitleBadge: true,
        hideNavBadges: true,
        hideLikeCounts: false,
        hideDMFloatingButton: false,
        hideStoriesBar: false,
        hideStoriesNotificationDots: false,
        // Privacy & limits
        suppressNotificationNag: true,
        suppressErrorReports: true,
        suppressClientEvents: true,
        // Off in this fork: the console "Stop!" warning protects against self-XSS scams.
        suppressSelfXSSWarning: false,
        blockDMReadReceipts: false,
        autoDismissCookieBanner: true,
        muteAutoplayVideo: false,
        hideActiveNow: false,
        sessionPostLimit: 30,
    };

    // Merge stored config with defaults so new keys get their defaults for existing users.
    // CONFIG_VERSION 2 (this fork): a config saved by upstream v2.2 (no _v) carries its
    // default sessionPostLimit of 0, which would silently disable the post limit.
    const CONFIG_VERSION = 3;
    let config = (() => {
        try {
            const stored = JSON.parse(localStorage.getItem('ig_clean_config'));
            if (!stored) return { ...DEFAULT_CONFIG, _v: CONFIG_VERSION };
            const merged = { ...DEFAULT_CONFIG, ...stored };
            const v = stored._v ?? 1;
            if (v < CONFIG_VERSION) {
                // v2: an upstream sessionPostLimit of 0 (its default) becomes this fork's default.
                if (v < 2 && !stored.sessionPostLimit) merged.sessionPostLimit = DEFAULT_CONFIG.sessionPostLimit;
                // v3: upstream saved suppressSelfXSSWarning: true with every config; restore the
                // console warning against self-XSS scams (the switch is still in the panel).
                if (v < 3) merged.suppressSelfXSSWarning = false;
                merged._v = CONFIG_VERSION;
                try {
                    localStorage.setItem('ig_clean_config', JSON.stringify(merged));
                } catch (_) {}
            }
            return merged;
        } catch (_) {
            return { ...DEFAULT_CONFIG, _v: CONFIG_VERSION };
        }
    })();

    function saveConfig() {
        localStorage.setItem('ig_clean_config', JSON.stringify(config));
    }

    // === PAGE-WORLD DATA LAYER ===
    // Everything that must patch the page's own objects: Instagram's JSON.parse, Response.json,
    // fetch, XHR, history, Notification and console. A userscript manager may run this script in
    // an isolated (content) world, where these patches would only see the script's own copies:
    // Userscripts on Safari does (see the header, @inject-into content). dataLayer() is therefore
    // self-contained (no outer variables) so that it can also be sent to the page as a blob:
    // script, which Instagram's CSP allows. It runs once per world: a marker on window tells the
    // page-world copy that the hooks are already there (Tampermonkey with @grant none runs this
    // script in the page, so its synchronous call installs them before Instagram's bundle).
    const NAV_EVENT = 'ig-clean-navigate';

    function dataLayer(config, LOG_PREFIX, navEvent, viaBlob) {
        const INSTALLED = Symbol.for('ig-clean-data-layer');
        if (window[INSTALLED]) return;
        Object.defineProperty(window, INSTALLED, { value: true });
        if (viaBlob)
            console.log(`${LOG_PREFIX} Data filters added to the page (the script runs in an isolated world).`);

        const originalParse = JSON.parse;
        const originalResponseJson = Response.prototype.json;

        let cleanedCount = { ads: 0, suggested: 0 };

        // === EARLY INTERCEPTS (before DOM) ===

        if (config.suppressNotificationNag) {
            try {
                Notification.requestPermission = () => Promise.resolve('default');
            } catch (_) {}
        }

        if (config.suppressSelfXSSWarning) {
            // Instagram fires two console.log calls when devtools is open:
            //   "%cStop!" (big red CSS) + a paragraph about social engineering.
            // Useless noise for anyone who deliberately installed a userscript.
            const _origLog = console.log;
            console.log = function (...args) {
                const first = typeof args[0] === 'string' ? args[0] : '';
                if (
                    first === '\n%cStop!' ||
                    first.includes('browser feature intended for developers') ||
                    first.includes('selfxss')
                )
                    return;
                return _origLog.apply(console, args);
            };
        }

        // === FETCH / XHR INTERCEPTOR ===
        // Single hook handles all request-level blocking to avoid chaining multiple wrappers.
        (function () {
            const ERROR_PATH = '/error/ig_web_error_reports/';
            const CLIENT_EVENTS = 'graph.instagram.com/logging_client_events';
            // Identified from HAR: these two mutations mark DMs as read.
            // Matched via X-FB-Friendly-Name header (stable across doc_id changes).
            const READ_MUTATIONS = new Set([
                'useIGDMarkThreadAsReadMutation',
                'useIGDMarkThreadAsReadValidationMutation',
            ]);

            function getFriendlyName(init) {
                const h = init?.headers;
                if (!h) return '';
                if (h instanceof Headers) return h.get('X-FB-Friendly-Name') || '';
                return h['X-FB-Friendly-Name'] || h['x-fb-friendly-name'] || '';
            }

            const _origFetch = window.fetch;
            window.fetch = function (resource, init) {
                const url = resource instanceof Request ? resource.url : String(resource);

                if (config.suppressErrorReports && url.includes(ERROR_PATH))
                    return Promise.resolve(new Response('', { status: 200 }));

                if (config.suppressClientEvents && url.includes(CLIENT_EVENTS))
                    return Promise.resolve(new Response('', { status: 200 }));

                if (
                    config.blockDMReadReceipts &&
                    url.includes('/api/graphql') &&
                    READ_MUTATIONS.has(getFriendlyName(init))
                ) {
                    console.log(`${LOG_PREFIX} Blocked DM read receipt:`, getFriendlyName(init));
                    return Promise.resolve(
                        new Response(JSON.stringify({ data: {} }), {
                            status: 200,
                            headers: { 'Content-Type': 'application/json' },
                        })
                    );
                }

                return _origFetch.apply(this, arguments);
            };

            // XHR belt-and-suspenders (Instagram may fall back to XHR on some paths)
            const _origOpen = XMLHttpRequest.prototype.open;
            XMLHttpRequest.prototype.open = function (method, url, ...rest) {
                this._igUrl = String(url);
                return _origOpen.apply(this, [method, url, ...rest]);
            };
            const _origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
            XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
                if (name === 'X-FB-Friendly-Name') this._igFriendlyName = value;
                return _origSetHeader.apply(this, arguments);
            };
            const _origSend = XMLHttpRequest.prototype.send;
            XMLHttpRequest.prototype.send = function (...args) {
                if (config.suppressErrorReports && this._igUrl?.includes(ERROR_PATH)) return;
                if (config.suppressClientEvents && this._igUrl?.includes(CLIENT_EVENTS)) return;
                if (
                    config.blockDMReadReceipts &&
                    this._igUrl?.includes('/api/graphql') &&
                    READ_MUTATIONS.has(this._igFriendlyName)
                ) {
                    console.log(`${LOG_PREFIX} Blocked DM read receipt (XHR):`, this._igFriendlyName);
                    return;
                }
                return _origSend.apply(this, args);
            };

            // Stub ReportingObserver so Instagram's JS-side report collection is a no-op.
            // NOTE: the browser's native Report-To mechanism sends outside JS — block that
            // at the network level: ||www.instagram.com/error/ig_web_error_reports/*
            if (config.suppressErrorReports) {
                try {
                    window.ReportingObserver = class {
                        observe() {}
                        disconnect() {}
                        takeRecords() {
                            return [];
                        }
                    };
                } catch (_) {}
            }
        })();

        // === DATA FILTERING ===

        // A post that is in the feed only because someone you follow reposted it. Live data: the
        // repost shows up as a REPOSTED_BY entry in media.floating_context_items (the reposter is
        // in media_note), and media.user.friendship_status.following is false for the author.
        // In the "For you" feed these posts arrive as suggestions (node.explore_story.media), in
        // the Following feed as node.media: both are checked (see hasRepostOfUnfollowed).
        // A collab where you follow a co-author is not a repost and is left to filterCollabPosts.
        function isRepostOfUnfollowed(media) {
            if (!media || media.user?.friendship_status?.following !== false) return false;
            const items = media.floating_context_items;
            if (!Array.isArray(items) || !items.some((i) => i?.floating_context_item_type === 'REPOSTED_BY')) {
                return false;
            }
            const coauthors = media.coauthor_producers;
            return !(Array.isArray(coauthors) && coauthors.some((u) => u?.friendship_status?.following === true));
        }

        function hasRepostOfUnfollowed(holder) {
            return (
                !!holder && (isRepostOfUnfollowed(holder.media) || isRepostOfUnfollowed(holder.explore_story?.media))
            );
        }

        function filterEdges(edges, contextName) {
            if (!Array.isArray(edges)) return edges;
            const before = edges.length;

            const filtered = edges.filter((edge) => {
                if (!edge?.node) return true;
                const node = edge.node;

                if (config.removeSponsored) {
                    if (node.ad) {
                        cleanedCount.ads++;
                        return false;
                    }
                    if (node.media?.ad_id || node.media?.is_sponsored === true || node.media?.product_type === 'ad') {
                        cleanedCount.ads++;
                        return false;
                    }
                }

                if (config.removeSuggested) {
                    if (node.suggested_users) {
                        cleanedCount.suggested++;
                        return false;
                    }
                    if (node.explore_story) {
                        cleanedCount.suggested++;
                        return false;
                    }
                }

                if (config.hideFriendReposts && hasRepostOfUnfollowed(node)) {
                    cleanedCount.suggested++;
                    console.log(`${LOG_PREFIX} Removing repost of an account you don't follow`);
                    return false;
                }

                if (config.filterCollabPosts) {
                    const producers = node.coauthor_producers ?? node.media?.coauthor_producers;
                    if (Array.isArray(producers) && producers.length > 0) {
                        console.log(`${LOG_PREFIX} Removing COLLAB post`);
                        return false;
                    }
                }

                // ai_label_info.gen_ai_detection_method is non-null for AI posts.
                // Confirmed values from live HAR: "CLASSIFIER_SCORE_HIGH", "AI_CREATED".
                if (config.filterAiContent) {
                    const aiInfo = node.ai_label_info ?? node.media?.ai_label_info;
                    if (aiInfo?.gen_ai_detection_method) {
                        console.log(`${LOG_PREFIX} Removing AI post:`, aiInfo.gen_ai_detection_method);
                        return false;
                    }
                }

                // NOTE: 'Add Yours' sticker detection in main-feed posts is uncertain.
                // The sticker structure may differ from Stories stickers. Enable this
                // toggle and check the console — if nothing logs, the field name is wrong.
                if (config.filterAddYours) {
                    const media = node.media || node;
                    const stickers = media.story_bloks_stickers || media.stickers;
                    if (
                        Array.isArray(stickers) &&
                        stickers.some((s) => s.type === 'add_yours' || s.bloks_sticker?.sticker_type === 'add_yours')
                    ) {
                        console.log(`${LOG_PREFIX} Removing Add Yours post`);
                        return false;
                    }
                }

                if (config.hideLikeCounts) {
                    const media = node.media || node;
                    media.like_count = null;
                    media.video_view_count = null;
                    media.play_count = null;
                    media.view_count = null;
                    media.fb_like_count = null;
                    media.like_and_view_counts_disabled = true;
                }

                return true;
            });

            if (filtered.length < before) {
                console.log(`${LOG_PREFIX} ${contextName}: ${before} → ${filtered.length}`);
            }
            return filtered;
        }

        function filterFeedItems(feedItems, contextName) {
            if (!Array.isArray(feedItems)) return feedItems;
            const before = feedItems.length;
            const filtered = feedItems.filter((item) => {
                if (!item) return true;
                if (config.removeSponsored && item.ad) {
                    cleanedCount.ads++;
                    return false;
                }
                if (config.removeSuggested) {
                    if (item.suggested_users) {
                        cleanedCount.suggested++;
                        return false;
                    }
                    if (item.explore_story) {
                        cleanedCount.suggested++;
                        return false;
                    }
                }
                if (
                    config.hideFriendReposts &&
                    (hasRepostOfUnfollowed(item) || isRepostOfUnfollowed(item.media_or_ad))
                ) {
                    cleanedCount.suggested++;
                    return false;
                }
                return true;
            });
            if (filtered.length < before) console.log(`${LOG_PREFIX} ${contextName}: ${before} → ${filtered.length}`);
            return filtered;
        }

        function deepCleanFeedData(obj, depth = 0, path = 'root') {
            if (!obj || typeof obj !== 'object' || depth > 10) return;

            if (obj.xdt_api__v1__feed__timeline__connection?.edges) {
                obj.xdt_api__v1__feed__timeline__connection.edges = filterEdges(
                    obj.xdt_api__v1__feed__timeline__connection.edges,
                    `Deep(${path})`
                );
            }
            if (config.removeSponsored && obj.xdt_injected_story_units?.ad_media_items?.length > 0) {
                cleanedCount.ads += obj.xdt_injected_story_units.ad_media_items.length;
                obj.xdt_injected_story_units.ad_media_items = [];
            }

            if (obj.data) deepCleanFeedData(obj.data, depth + 1, path + '.data');
            if (obj.result) deepCleanFeedData(obj.result, depth + 1, path + '.result');

            if (Array.isArray(obj.require)) {
                for (let i = 0; i < obj.require.length; i++) {
                    const req = obj.require[i];
                    if (Array.isArray(req)) {
                        for (let j = 0; j < req.length; j++)
                            deepCleanFeedData(req[j], depth + 1, path + `.require[${i}][${j}]`);
                    }
                }
            }
            if (obj.__bbox) deepCleanFeedData(obj.__bbox, depth + 1, path + '.__bbox');
        }

        function cleanFeedData(obj) {
            if (!obj || typeof obj !== 'object') return obj;

            deepCleanFeedData(obj);

            if (obj.data?.xdt_api__v1__feed__timeline__connection?.edges) {
                obj.data.xdt_api__v1__feed__timeline__connection.edges = filterEdges(
                    obj.data.xdt_api__v1__feed__timeline__connection.edges,
                    'Main Feed'
                );
            }
            if (obj.xdt_api__v1__feed__timeline__connection?.edges) {
                obj.xdt_api__v1__feed__timeline__connection.edges = filterEdges(
                    obj.xdt_api__v1__feed__timeline__connection.edges,
                    'Feed (Pagination)'
                );
            }

            if (obj.data?.xdt_api__v1__feed__timeline__connection?.edges) {
                for (const edge of obj.data.xdt_api__v1__feed__timeline__connection.edges) {
                    const groups = edge?.node?.end_of_feed_demarcator?.group_set?.groups;
                    if (Array.isArray(groups)) {
                        for (const group of groups) {
                            if (group.feed_items) group.feed_items = filterFeedItems(group.feed_items, 'End of Feed');
                        }
                    }
                }
            }

            if (config.removeSponsored && obj.data?.xdt_injected_story_units?.ad_media_items) {
                const count = obj.data.xdt_injected_story_units.ad_media_items.length;
                if (count > 0) {
                    obj.data.xdt_injected_story_units.ad_media_items = [];
                    cleanedCount.ads += count;
                }
            }

            if (obj.result?.data?.xdt_api__v1__feed__timeline__connection?.edges) {
                obj.result.data.xdt_api__v1__feed__timeline__connection.edges = filterEdges(
                    obj.result.data.xdt_api__v1__feed__timeline__connection.edges,
                    'Preloaded Feed'
                );
            }

            return obj;
        }

        JSON.parse = function (text, reviver) {
            const data = originalParse.call(JSON, text, reviver);
            try {
                if (data && typeof data === 'object') cleanFeedData(data);
            } catch (e) {
                console.error(`${LOG_PREFIX} JSON.parse hook error:`, e);
            }
            return data;
        };

        Response.prototype.json = async function () {
            const data = await originalResponseJson.call(this);
            try {
                if (data && typeof data === 'object') cleanFeedData(data);
            } catch (e) {
                console.error(`${LOG_PREFIX} Response.json hook error:`, e);
            }
            return data;
        };

        setInterval(() => {
            if (cleanedCount.ads > 0 || cleanedCount.suggested > 0) {
                console.log(
                    `${LOG_PREFIX} Stats — ${cleanedCount.ads} ads, ${cleanedCount.suggested} suggested removed`
                );
            }
        }, 30000);

        // === HISTORY HOOKS ===
        // The content world cannot see the page's history calls: they are announced with an event
        // on window, which every world receives (see SPA NAVIGATION HOOK).
        const _origPushState = history.pushState;
        history.pushState = function (...args) {
            _origPushState.apply(this, args);
            window.dispatchEvent(new Event(navEvent));
        };

        const _origReplaceState = history.replaceState;
        history.replaceState = function (...args) {
            _origReplaceState.apply(this, args);
            window.dispatchEvent(new Event(navEvent));
        };
    }

    dataLayer(config, LOG_PREFIX, NAV_EVENT, false);

    // In an isolated world the call above patched only this world's objects: the same layer is
    // added to the page. A dynamically added script runs asynchronously, so Instagram may parse
    // its first data before it: the DOM blur fallback covers that first paint. In the page world
    // the copy finds the marker and does nothing.
    (function injectDataLayerIntoPage() {
        try {
            const source = `(${dataLayer})(${JSON.stringify(config)}, ${JSON.stringify(LOG_PREFIX)}, ${JSON.stringify(NAV_EVENT)}, true);`;
            const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
            const script = document.createElement('script');
            script.src = url;
            const cleanup = () => {
                URL.revokeObjectURL(url);
                script.remove();
            };
            script.onload = cleanup;
            script.onerror = () => {
                cleanup();
                console.warn(`${LOG_PREFIX} The page refused the data filters: ads and suggestions are only blurred.`);
            };
            (document.head || document.documentElement).appendChild(script);
        } catch (e) {
            console.warn(`${LOG_PREFIX} Could not add the data filters to the page:`, e);
        }
    })();

    // === REDIRECTS ===
    const path = window.location.pathname;

    if (config.redirectToFollowing && path === '/' && !window.location.search) {
        window.location.replace('/?variant=following');
    }
    // disableExplore no longer redirects /explore/: Instagram's magnifier opens it, and it
    // holds the search box. Only the recommendation grid is hidden (see EXPLORE GRID).
    // The Reels tab and audio pages (grids of reels) go home. A single reel (/reels/<id>/,
    // e.g. shared in a DM) stays reachable and is locked (see REEL LOCK).
    const REELS_GRID_PATH = /^\/reels(\/|\/audio(\/.*)?)?$/;
    const EXPLORE_PEOPLE_PATH = /^\/explore\/people(\/.*)?$/;
    function isBlockedPath(p) {
        return (
            (config.disableReels && REELS_GRID_PATH.test(p)) || (config.disableExplore && EXPLORE_PEOPLE_PATH.test(p))
        );
    }
    // Straight to the final feed URL: "/" would trigger the Following redirect, a second load.
    const homeUrl = () => (config.redirectToFollowing ? '/?variant=following' : '/');
    if (isBlockedPath(path)) {
        window.location.replace(homeUrl());
    }

    // === SETTINGS UI ===
    function createSettingsUI() {
        if (localStorage.getItem('ig_clean_hidden') === 'true') {
            console.log(`${LOG_PREFIX} Button hidden. Visit instagram.com/#ig-clean-show to restore.`);
            return;
        }

        const btn = document.createElement('button');
        btn.id = 'ig-clean-btn';
        btn.innerText = 'IG Clean';

        if (isMobile) {
            btn.style.cssText = [
                'position: fixed',
                // Above Instagram's mobile tab bar (50 px high, at the bottom of the viewport).
                'bottom: calc(66px + env(safe-area-inset-bottom, 0px))',
                'right: 16px',
                'z-index: 9999',
                'background: #333',
                'color: white',
                'border: none',
                'padding: 12px 16px',
                'border-radius: 20px',
                'cursor: pointer',
                'opacity: 0.6',
                'font-size: 13px',
                'font-family: -apple-system, sans-serif',
                '-webkit-tap-highlight-color: transparent',
                'touch-action: manipulation',
            ].join(';');
            btn.addEventListener(
                'touchstart',
                () => {
                    btn.style.opacity = '1';
                },
                { passive: true }
            );
            btn.addEventListener(
                'touchend',
                () => {
                    btn.style.opacity = '0.6';
                },
                { passive: true }
            );
        } else {
            btn.style.cssText =
                'position: fixed; bottom: 20px; left: 20px; z-index: 9999; background: #333; color: white; border: none; padding: 8px 12px; border-radius: 4px; cursor: pointer; opacity: 0.5; font-size: 12px;';
            btn.onmouseover = () => (btn.style.opacity = '1');
            btn.onmouseout = () => (btn.style.opacity = '0.5');
        }

        btn.addEventListener('click', openModal);
        document.body.appendChild(btn);
    }

    function openModal() {
        const overlay = document.createElement('div');
        overlay.id = 'ig-clean-overlay';

        if (isMobile) {
            overlay.style.cssText = [
                'position: fixed',
                'top: 0',
                'left: 0',
                'width: 100%',
                'height: 100%',
                'background: rgba(0,0,0,0.75)',
                'z-index: 10000',
                'display: flex',
                'justify-content: center',
                'align-items: flex-end',
            ].join(';');
        } else {
            overlay.style.cssText =
                'position: fixed; top: 0; left: 0; width: 100%; height: 100%; background: rgba(0,0,0,0.8); z-index: 10000; display: flex; justify-content: center; align-items: center;';
        }

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay && document.body.contains(overlay)) document.body.removeChild(overlay);
        });

        const modal = document.createElement('div');

        if (isMobile) {
            modal.style.cssText = [
                'background: #1c1c1e',
                'color: white',
                'padding: 20px 20px 40px',
                'border-radius: 16px 16px 0 0',
                'width: 100%',
                'max-width: 480px',
                'font-family: -apple-system, sans-serif',
                'box-sizing: border-box',
                'max-height: 85vh',
                'overflow-y: auto',
                '-webkit-overflow-scrolling: touch',
            ].join(';');
            const handle = document.createElement('div');
            handle.style.cssText = 'width:36px;height:4px;background:#555;border-radius:2px;margin:0 auto 16px;';
            modal.appendChild(handle);
        } else {
            modal.style.cssText =
                'background: white; padding: 20px; border-radius: 8px; width: 340px; color: #000 !important; font-family: sans-serif; max-height: 90vh; overflow-y: auto; box-shadow: 0 4px 12px rgba(0,0,0,0.15); position: relative;';
        }

        // Header
        const header = document.createElement('div');
        header.style.cssText =
            'display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;';

        const title = document.createElement('h3');
        title.innerText = 'IG Distraction Free';

        const closeX = document.createElement('button');
        closeX.innerText = '✕';
        closeX.title = 'Close';

        if (isMobile) {
            title.style.cssText = 'margin:0;font-size:17px;font-weight:600;color:white;';
            closeX.style.cssText =
                'background:none;border:none;color:#888;font-size:18px;cursor:pointer;padding:4px 8px;-webkit-tap-highlight-color:transparent;touch-action:manipulation;';
        } else {
            title.style.cssText = 'margin:0;color:black;font-size:15px;';
            closeX.style.cssText =
                'background:none;border:none;font-size:16px;cursor:pointer;color:#555;line-height:1;padding:2px 6px;border-radius:4px;';
            closeX.onmouseover = () => (closeX.style.background = '#eee');
            closeX.onmouseout = () => (closeX.style.background = 'none');
        }

        closeX.addEventListener('click', () => {
            if (document.body.contains(overlay)) document.body.removeChild(overlay);
        });

        header.appendChild(title);
        header.appendChild(closeX);
        modal.appendChild(header);

        // Toggle factory. Each toggle registers a setter, so that switching one key can switch the
        // keys linked to it (LINKED_TOGGLES) and keep their switches in sync on screen.
        const toggleSetters = {};
        const LINKED_TOGGLES = {
            // "For you" reposts of unfollowed accounts arrive as suggestions: turning suggestion
            // removal on turns repost removal on too. Turning it off leaves reposts as they are.
            removeSuggested: ['hideFriendReposts'],
        };
        const onUserToggle = (key, checked) => {
            if (!checked) return;
            for (const linked of LINKED_TOGGLES[key] || []) toggleSetters[linked]?.(true);
        };

        const createToggle = (key, label) => {
            if (isMobile) {
                const row = document.createElement('label');
                row.style.cssText =
                    'display:flex;align-items:center;justify-content:space-between;padding:14px 0;border-bottom:1px solid #333;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation;';

                const text = document.createElement('span');
                text.innerText = label;
                text.style.cssText = 'font-size:15px;color:white;flex:1;padding-right:12px;';

                const switchEl = document.createElement('div');
                switchEl.style.cssText =
                    'width:51px;height:31px;border-radius:16px;position:relative;flex-shrink:0;transition:background 0.2s;background:' +
                    (config[key] ? '#34c759' : '#39393d') +
                    ';';

                const thumb = document.createElement('div');
                thumb.style.cssText =
                    'width:27px;height:27px;border-radius:50%;background:white;position:absolute;top:2px;transition:left 0.2s;left:' +
                    (config[key] ? '22px' : '2px') +
                    ';box-shadow:0 1px 3px rgba(0,0,0,0.4);';
                switchEl.appendChild(thumb);

                const input = document.createElement('input');
                input.type = 'checkbox';
                input.checked = config[key];
                input.style.cssText = 'position:absolute;opacity:0;width:0;height:0;';
                const set = (checked) => {
                    input.checked = checked;
                    config[key] = checked;
                    saveConfig();
                    switchEl.style.background = checked ? '#34c759' : '#39393d';
                    thumb.style.left = checked ? '22px' : '2px';
                };
                toggleSetters[key] = set;
                input.addEventListener('change', () => {
                    set(input.checked);
                    onUserToggle(key, input.checked);
                });

                row.appendChild(text);
                row.appendChild(switchEl);
                row.appendChild(input);
                row.addEventListener('click', (e) => {
                    // A click on the row toggles here, and the label's default (activating the
                    // checkbox) is cancelled to avoid a double toggle. A click on the checkbox
                    // itself (keyboard, VoiceOver) keeps its default and goes through 'change'.
                    if (e.target === input) return;
                    e.preventDefault();
                    set(!input.checked);
                    onUserToggle(key, input.checked);
                });
                return row;
            } else {
                // label+input: browser's native toggle mechanism — immune to Instagram's
                // SPA click interceptors because label→input wiring is handled by the UA.
                const row = document.createElement('label');
                row.dataset.igRow = '1';
                row.style.cssText = 'margin:8px 0;padding:4px 0;';

                const text = document.createElement('span');
                text.innerText = label;
                text.style.cssText = 'font-size:14px;color:#000;flex:1;padding-right:12px;';

                const track = document.createElement('div');
                track.style.cssText =
                    'width:42px;height:24px;border-radius:12px;position:relative;flex-shrink:0;transition:background 0.2s;background:' +
                    (config[key] ? '#0095f6' : '#ccc') +
                    ';';

                const thumb = document.createElement('div');
                thumb.style.cssText =
                    'width:20px;height:20px;border-radius:50%;background:white;position:absolute;top:2px;transition:left 0.2s;left:' +
                    (config[key] ? '20px' : '2px') +
                    ';box-shadow:0 1px 3px rgba(0,0,0,0.3);';
                track.appendChild(thumb);

                const input = document.createElement('input');
                input.type = 'checkbox';
                input.checked = config[key];
                const set = (checked) => {
                    input.checked = checked;
                    config[key] = checked;
                    saveConfig();
                    track.style.background = checked ? '#0095f6' : '#ccc';
                    thumb.style.left = checked ? '20px' : '2px';
                };
                toggleSetters[key] = set;
                input.addEventListener('change', () => {
                    set(input.checked);
                    onUserToggle(key, input.checked);
                });

                row.appendChild(text);
                row.appendChild(track);
                row.appendChild(input);
                return row;
            }
        };

        const sectionLabel = (label) => {
            const el = document.createElement('div');
            el.innerText = label;
            if (isMobile) {
                el.style.cssText =
                    'font-size:12px;color:#888;text-transform:uppercase;letter-spacing:0.5px;margin:20px 0 4px;';
            } else {
                el.style.cssText =
                    'font-size:11px;color:#888;text-transform:uppercase;letter-spacing:0.5px;margin:14px 0 4px;border-top:1px solid #eee;padding-top:10px;';
            }
            return el;
        };

        modal.appendChild(sectionLabel('Sponsored'));
        modal.appendChild(createToggle('removeSponsored', 'Remove Sponsored (Data Filter)'));
        modal.appendChild(createToggle('blurSponsored', 'Blur Sponsored (Fallback)'));

        modal.appendChild(sectionLabel('Suggested'));
        modal.appendChild(createToggle('removeSuggested', 'Remove Suggested (Data Filter)'));
        modal.appendChild(createToggle('hideFriendReposts', 'Hide Reposts (unfollowed authors only)'));
        modal.appendChild(createToggle('blurSuggested', 'Blur Suggested (Fallback)'));

        modal.appendChild(sectionLabel('Navigation'));
        modal.appendChild(createToggle('redirectToFollowing', 'Default to "Following" Feed'));
        modal.appendChild(createToggle('disableExplore', 'Hide Explore Grid (keep search)'));
        modal.appendChild(createToggle('disableReels', 'Disable Reels Page & Sidebar'));
        modal.appendChild(createToggle('lockReels', 'Lock Opened Reel (no scrolling to others)'));
        modal.appendChild(createToggle('hideThreadsNav', 'Hide Threads Link in Sidebar'));

        modal.appendChild(sectionLabel('Feed Content'));
        modal.appendChild(createToggle('hideNewPostsBanner', 'Hide "New Posts" Banner'));
        modal.appendChild(createToggle('filterCollabPosts', 'Filter Collab / Partnership Posts'));
        modal.appendChild(createToggle('filterAiContent', 'Filter AI-Generated Posts'));
        modal.appendChild(createToggle('filterAddYours', 'Filter "Add Yours" Chain Posts'));

        modal.appendChild(sectionLabel('Stories'));
        modal.appendChild(createToggle('hideStoriesBar', 'Hide Stories Bar Entirely'));
        modal.appendChild(createToggle('hideStoriesNotificationDots', 'Hide Story Ring Notification Dots'));

        modal.appendChild(sectionLabel('Interface'));
        modal.appendChild(createToggle('hideDownloadAppBanner', 'Hide "Download App" Banner'));
        modal.appendChild(createToggle('hideBoostButtons', 'Hide "Boost Post" Upsell Buttons'));
        modal.appendChild(createToggle('hideTabTitleBadge', 'Strip Unread Count from Tab Title'));
        modal.appendChild(createToggle('hideNavBadges', 'Hide Notification Count Badges on Nav Icons'));
        modal.appendChild(createToggle('hideLikeCounts', 'Hide Like & View Counts'));
        modal.appendChild(createToggle('hideDMFloatingButton', 'Hide Floating DM Button (Mobile)'));

        modal.appendChild(sectionLabel('Privacy & Limits'));
        modal.appendChild(createToggle('suppressNotificationNag', 'Suppress Notification Permission Nag'));
        modal.appendChild(createToggle('suppressSelfXSSWarning', 'Suppress "Stop!" Console Warning'));
        modal.appendChild(createToggle('suppressErrorReports', 'Block Error & Telemetry Reports'));
        modal.appendChild(createToggle('suppressClientEvents', 'Block Client Event Reports (graph.instagram.com)'));
        modal.appendChild(createToggle('blockDMReadReceipts', 'Block DM Read Receipts ("Seen")'));
        modal.appendChild(createToggle('autoDismissCookieBanner', 'Auto-Dismiss Cookie Consent Banner'));
        modal.appendChild(createToggle('muteAutoplayVideo', 'Mute Autoplay Videos'));
        modal.appendChild(createToggle('hideActiveNow', 'Hide "Active Now" Presence Indicator'));

        // Session post limit — number input, not a toggle
        const limitRow = (() => {
            if (isMobile) {
                const row = document.createElement('div');
                row.style.cssText =
                    'display:flex;align-items:center;justify-content:space-between;padding:14px 0;border-bottom:1px solid #333;';
                const text = document.createElement('span');
                text.innerText = 'Session Post Limit (0 = off)';
                text.style.cssText = 'font-size:15px;color:white;flex:1;padding-right:12px;';
                const input = document.createElement('input');
                input.type = 'number';
                input.min = '0';
                input.max = '500';
                input.value = config.sessionPostLimit;
                input.style.cssText =
                    'width:60px;padding:6px;border-radius:8px;border:1px solid #555;background:#2c2c2e;color:white;font-size:15px;text-align:center;';
                input.onchange = () => {
                    config.sessionPostLimit = parseInt(input.value) || 0;
                    saveConfig();
                };
                row.appendChild(text);
                row.appendChild(input);
                return row;
            } else {
                const wrapper = document.createElement('div');
                wrapper.style.cssText =
                    'margin:10px 0;color:black;display:flex;align-items:center;gap:8px;font-size:14px;';
                wrapper.appendChild(document.createTextNode('Session Post Limit (0 = off)'));
                const input = document.createElement('input');
                input.type = 'number';
                input.min = '0';
                input.max = '500';
                input.value = config.sessionPostLimit;
                input.style.cssText =
                    'width:55px;padding:4px 6px;border:1px solid #ccc;border-radius:4px;font-size:14px;text-align:center;';
                input.onchange = () => {
                    config.sessionPostLimit = parseInt(input.value) || 0;
                    saveConfig();
                };
                wrapper.appendChild(input);
                return wrapper;
            }
        })();
        modal.appendChild(limitRow);

        // Close & Reload
        const closeBtn = document.createElement('button');
        closeBtn.innerText = isMobile ? 'Done' : 'Close & Reload';
        if (isMobile) {
            closeBtn.style.cssText =
                'margin-top:24px;padding:14px;background:#0a84ff;color:white;border:none;border-radius:12px;font-size:16px;font-weight:600;width:100%;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation;';
        } else {
            closeBtn.style.cssText =
                'margin-top:15px;padding:8px 16px;background:#0095f6;color:white;border:none;border-radius:4px;cursor:pointer;width:100%;';
        }
        closeBtn.addEventListener('click', () => {
            if (document.body.contains(overlay)) document.body.removeChild(overlay);
            window.location.reload();
        });
        modal.appendChild(closeBtn);

        // Hide Forever
        const sep = document.createElement('hr');
        sep.style.cssText = isMobile ? 'border-color:#333;margin:20px 0 12px;' : 'margin:12px 0 8px;';
        modal.appendChild(sep);

        const dangerNote = document.createElement('p');
        dangerNote.innerText =
            'Hide this button permanently (settings still apply). To restore, visit instagram.com/#ig-clean-show';
        dangerNote.style.cssText = isMobile
            ? 'font-size:12px;color:#888;margin:0 0 10px;line-height:1.5;'
            : 'font-size:11px;color:#888;margin:0 0 8px;line-height:1.4;';
        modal.appendChild(dangerNote);

        const hideBtn = document.createElement('button');
        hideBtn.innerText = 'Hide This Button Forever';
        if (isMobile) {
            hideBtn.style.cssText =
                'padding:12px;background:transparent;color:#ff453a;border:1.5px solid #ff453a;border-radius:12px;font-size:14px;width:100%;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation;';
        } else {
            hideBtn.style.cssText =
                'padding:7px 16px;background:#fff;color:#e0245e;border:1.5px solid #e0245e;border-radius:4px;cursor:pointer;width:100%;font-size:13px;';
            hideBtn.onmouseover = () => {
                hideBtn.style.background = '#fff0f4';
            };
            hideBtn.onmouseout = () => {
                hideBtn.style.background = '#fff';
            };
        }
        hideBtn.addEventListener('click', () => {
            localStorage.setItem('ig_clean_hidden', 'true');
            const floatingBtn = document.getElementById('ig-clean-btn');
            if (floatingBtn) floatingBtn.remove();
            if (document.body.contains(overlay)) document.body.removeChild(overlay);
        });
        modal.appendChild(hideBtn);

        overlay.appendChild(modal);
        document.body.appendChild(overlay);
    }

    // === RESTORE TRIGGERS ===
    if (window.location.hash === '#ig-clean-show') {
        localStorage.removeItem('ig_clean_hidden');
        history.replaceState(null, '', window.location.pathname + window.location.search);
        console.log(`${LOG_PREFIX} Settings button restored via URL trigger.`);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', createSettingsUI);
    } else {
        createSettingsUI();
    }

    // === SIDEBAR / NAV HIDING ===
    function hideSidebarItems() {
        const selectors = [];
        if (config.disableReels) selectors.push('a[href="/reels/"]');
        // Threads may appear as an internal or external link depending on Instagram version
        if (config.hideThreadsNav)
            selectors.push('a[href="/threads/"]', 'a[href*="threads.net"]', 'a[href*="threads.com"]');
        if (selectors.length === 0) return;

        for (const link of document.querySelectorAll(selectors.join(', '))) {
            // The <span class="html-span"> holds the link; its parent <div> is the flex item.
            // No fallback: if Instagram renames the class, or on another layout, a guessed
            // ancestor can be the block that also holds Messages and Explore. The links
            // themselves are hidden by CSS anyway (see buildDynamicCSS).
            const item = link.closest('span[class*="html-span"]')?.parentElement;
            if (!item || item.dataset.igCleanHidden || item.querySelectorAll('a[href]').length > 1) continue;
            item.dataset.igCleanHidden = 'true';
            item.style.display = 'none';
        }
    }

    // === CSS STYLES ===
    const buildDynamicCSS = () => {
        let css = `
            #ig-clean-overlay {
                pointer-events: auto !important;
            }
            #ig-clean-overlay [data-ig-row] {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                pointer-events: auto !important;
                cursor: pointer !important;
                user-select: none !important;
                width: 100% !important;
                box-sizing: border-box !important;
            }
            #ig-clean-overlay [data-ig-row] * {
                pointer-events: none !important;
            }
            #ig-clean-overlay input[type="checkbox"] {
                all: initial;
                position: absolute !important;
                opacity: 0 !important;
                width: 0 !important;
                height: 0 !important;
                pointer-events: none !important;
            }
            .ig-clean-blurred {
                filter: blur(8px) !important;
                opacity: 0.3 !important;
                pointer-events: none !important;
                transition: filter 0.3s, opacity 0.3s;
            }
            .ig-clean-blurred::before {
                content: "Filtered";
                position: absolute;
                top: 50%;
                left: 50%;
                transform: translate(-50%, -50%);
                background: rgba(0,0,0,0.7);
                color: white;
                padding: 8px 16px;
                border-radius: 4px;
                font-size: 14px;
                z-index: 1000;
                pointer-events: none;
            }
        `;

        if (config.hideLikeCounts) {
            // NOTE: These selectors are best-effort — Instagram's like count DOM varies.
            // If counts are still visible, open devtools, inspect the count element,
            // and share the aria-label or class with us to tune this.
            css += `
                [aria-label$=" likes"], [aria-label$=" like"],
                [aria-label*=" likes,"], [aria-label*=" views"] { display: none !important; }
            `;
        }

        if (config.hideStoriesNotificationDots) {
            // Story rings are <canvas> elements inside [data-pagelet="story_tray"] (confirmed from live DOM)
            css += `
                [data-pagelet="story_tray"] canvas { display: none !important; }
            `;
        }

        if (config.hideActiveNow) {
            // NOTE: Instagram's "Active now" indicator uses dynamic class names.
            // These selectors are best-effort and likely need tuning after testing.
            css += `
                [aria-label="Active now"], [title="Active now"],
                [aria-label*="Active"] span[style*="background"] { display: none !important; }
            `;
        }

        if (config.hideNavBadges) {
            // Notification count badges on sidebar/nav icons (Relationships, Messages, etc.)
            // Rendered as fixed-position tooltips; :has() targets the whole badge by its stable aria-label.
            css += `
                [role="tooltip"]:has(span[aria-label="Relationships"]),
                [role="tooltip"]:has(span[aria-label="Messages"]) { display: none !important; }
            `;
        }

        if (config.hideDMFloatingButton) {
            // Floating DM button on mobile — confirmed stable pagelet attribute from live DOM
            css += `
                [data-pagelet="IGDChatTabsRootContentOffMsys"] { display: none !important; }
            `;
        }

        if (config.hideThreadsNav) {
            // Threads appears in a "More apps from Meta" popup (role="dialog"), not the main nav.
            // The href includes a tracking param (?xmt=...) so we must use href*= contains-match.
            // CSS is the only reliable approach since the popup is not in the DOM until clicked.
            css += `
                a[href*="threads.com"], a[href*="threads.net"], a[href="/threads/"] { display: none !important; }
            `;
        }

        if (config.disableReels) {
            // CSS twin of hideSidebarItems() for the Reels button, so it never flashes in
            // before the JS scan. Live DOM: flex item <div> > span.html-span > div > a.
            // Two separate rules: a browser without :has() drops only the first one.
            css += `
                a[href="/reels/"] { display: none !important; }
                div:has(> span[class*="html-span"] > div > a[href="/reels/"]):not(:has(a[href]:not([href="/reels/"]))) {
                    display: none !important;
                }
            `;
        }

        if (config.lockReels) {
            // The reel player (overlay from the feed or /reels/<id>/ page) is a vertical
            // scroll-snap list. Locked lists get no scrollbar, and the up/down arrows go.
            css += `
                [data-ig-clean-reel-lock] { overflow: hidden !important; overscroll-behavior: contain !important; }
                [role="toolbar"][aria-label*="reel" i][aria-label*="navigation" i],
                [role="toolbar"][aria-label*="reel" i][aria-label*="commandes" i] { display: none !important; }
            `;
            // Mobile: the reel's action column (like... more) fills the bottom right, under the
            // settings button; the top right of the player is free.
            if (isMobile) {
                css += `
                    html:has([data-ig-clean-reel-lock]) #ig-clean-btn {
                        top: calc(env(safe-area-inset-top, 0px) + 12px) !important;
                        bottom: auto !important;
                    }
                `;
            }
        }

        if (config.disableExplore) {
            // Adapted from shbernal/instagram-feed-blocker (MIT), src/content/selectors.ts.
            // `main > div` holds the search slot, the tabs and the grid. Focusing the search
            // box collapses it into one slot holding the input and its results, and
            // `:not(:has(input))` keeps that slot visible. Only applied on /explore/ itself:
            // /explore/search/, /explore/tags/ and /explore/locations/ stay untouched.
            const scope = 'html[data-ig-clean-explore] main[role="main"] > div > div';
            css += `
                ${scope}:has(> div > [role="tablist"]):not(:has(input)),
                ${scope}:has(a[href^="/p/"]):not(:has(input)),
                ${scope}:has(a[href^="/reel/"]):not(:has(input)),
                ${scope}:has(a[href^="/reels/"]):not(:has(input)) { display: none !important; }
            `;
        }

        return css;
    };

    const styleEl = document.createElement('style');
    styleEl.textContent = buildDynamicCSS();
    (document.head || document.documentElement).appendChild(styleEl);

    // === EXPLORE GRID ===
    const EXPLORE_GRID_VIDEOS = 'main[role="main"] > div > div:not(:has(input)) video';

    // Instagram changes the URL before it swaps the page: leaving Explore, its grid would show
    // until the next page is rendered (half a second, more on a slow network). The grid stays
    // hidden until Explore's <main> is gone, 5 s at most in case Instagram keeps the element.
    let leavingExplore = null; // { main, since } while waiting for Explore's page to go
    const isExplorePath = () => /^\/explore\/?$/.test(window.location.pathname);
    function updateExploreRoute() {
        const root = document.documentElement;
        if (config.disableExplore && isExplorePath()) {
            root.setAttribute('data-ig-clean-explore', '');
            leavingExplore = null;
            return;
        }
        if (!root.hasAttribute('data-ig-clean-explore') || leavingExplore) return;
        const main = document.querySelector('main[role="main"]');
        if (!main) {
            root.removeAttribute('data-ig-clean-explore');
            return;
        }
        const leaving = { main, since: performance.now() };
        leavingExplore = leaving;
        const wait = () => {
            if (leavingExplore !== leaving) return; // back on Explore, or a newer departure
            if (leaving.main.isConnected && performance.now() - leaving.since < 5000) {
                setTimeout(wait, 100);
                return;
            }
            leavingExplore = null;
            root.removeAttribute('data-ig-clean-explore');
        };
        wait();
    }
    updateExploreRoute();

    function pauseExploreGridVideos() {
        // Only on Explore itself: while leaving it, the next page's videos may already be there.
        if (!document.documentElement.hasAttribute('data-ig-clean-explore') || !isExplorePath()) return;
        for (const v of document.querySelectorAll(EXPLORE_GRID_VIDEOS)) {
            v.muted = true;
            if (!v.paused) v.pause();
        }
    }

    // === REEL LOCK ===
    // Opening a reel shows Instagram's reel player: a scroll-snap list where scrolling,
    // the arrows or the keyboard bring the next reels. Each player is pinned, for its whole
    // life, to the reel that was opened: overflow is hidden (wheel, touch), paging keys are
    // swallowed, the arrows are hidden (English and French labels), and any scroll that still
    // happens after the user's first input (Instagram's own scrollTo, focus, auto-advance) is
    // undone. The player is unmounted when closed, so locks are never re-anchored on
    // navigation. On mobile web the player is not a scroll-snap list but a pager with its own
    // drag handler (touch-action: none, items moved with transforms): there, vertical drags
    // are swallowed instead (see the drag handler below).
    const REEL_PLAYER_PATH = /^\/reels\/(?!audio(\/|$))[^/]+\/?$/;
    const LOCK_ATTR = 'data-ig-clean-reel-lock';
    const SNAP_Y = /^(y|block|both)\b/;
    const videoChecks = new WeakMap(); // video -> times examined without finding a player

    function findReelScroller(video) {
        let el = video.parentElement;
        for (let i = 0; el && i < 30; i++, el = el.parentElement) {
            // Never the page itself: a lock there would freeze the feed after leaving the reel.
            if (el === document.body || el === document.documentElement) return null;
            if (el.hasAttribute(LOCK_ATTR)) return null;
            const cs = getComputedStyle(el);
            if (/(auto|scroll)/.test(cs.overflowY) && (SNAP_Y.test(cs.scrollSnapType) || cs.touchAction === 'none')) {
                return el;
            }
        }
        return null;
    }

    function lockReelScroller(el) {
        el.setAttribute(LOCK_ATTR, '');
        let anchor = null; // the item showing the opened reel
        let offset = 0; // its distance from the top of the list when pinned
        let pinnedTop = null; // numeric fallback while no anchor is known

        let settling = true;
        const findAnchor = () => {
            const top = el.getBoundingClientRect().top;
            return (
                [...el.children].find((c) => {
                    const r = c.getBoundingClientRect();
                    return r.height > 0 && r.bottom > top + 50 && c.querySelector('video');
                }) || null
            );
        };
        // Once pinned, the other reels are inert: focusing an element still scrolls an
        // overflow:hidden list, so Tab (or a screen reader) would land on the next reels'
        // invisible buttons, and Enter would like or follow something that is not on screen.
        const applyInert = () => {
            if (settling || !anchor) return;
            for (const c of el.children) c.inert = c !== anchor;
        };
        const setAnchor = () => {
            anchor = findAnchor();
            if (anchor) offset = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top;
            pinnedTop = el.scrollTop;
            applyInert();
        };
        new MutationObserver(applyInert).observe(el, { childList: true });
        // Until the user acts (wheel, touch, pointer, key; 5 s at most), the player is still
        // settling on the reel that was opened: Instagram scrolls to it after mounting, later on
        // a slow network. Scrolls in that phase move the anchor instead of being undone.
        const SETTLE_EVENTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
        const endSettling = () => {
            if (!settling) return;
            settling = false;
            for (const t of SETTLE_EVENTS) window.removeEventListener(t, endSettling, true);
            if (!el.isConnected) return;
            setAnchor();
            // No item with a video in view yet: retry for a while.
            let tries = 0;
            const retry = () => {
                if (anchor || !el.isConnected || ++tries > 20) return;
                setAnchor();
                setTimeout(retry, 300);
            };
            if (!anchor) setTimeout(retry, 300);
        };
        for (const t of SETTLE_EVENTS) window.addEventListener(t, endSettling, { capture: true, passive: true });
        setTimeout(endSettling, 5000);

        const pin = () => {
            if (settling) {
                setAnchor();
                return;
            }
            if (anchor && !anchor.isConnected) {
                // Instagram replaced the node: hold the position, then re-take the item there.
                anchor = null;
                if (pinnedTop !== null) el.scrollTop = pinnedTop;
                setAnchor();
                return;
            }
            if (anchor) {
                const delta = anchor.getBoundingClientRect().top - el.getBoundingClientRect().top - offset;
                if (Math.abs(delta) > 1) el.scrollTop += delta;
                pinnedTop = el.scrollTop;
            } else if (pinnedTop !== null && Math.abs(el.scrollTop - pinnedTop) > 1) {
                el.scrollTop = pinnedTop;
            }
        };
        el.addEventListener('scroll', pin, { passive: true });
        setAnchor();
        console.log(`${LOG_PREFIX} Reel player locked`);
    }

    function lockReelPlayers() {
        if (!config.lockReels || !REEL_PLAYER_PATH.test(window.location.pathname)) return;
        for (const v of document.querySelectorAll('video')) {
            if (v.closest(`[${LOCK_ATTR}]`)) continue;
            // A video is examined a few times (styles may not be applied at mount), then
            // left alone: under a stale /reels/<id>/ URL over DMs or the feed, this stays cheap.
            const n = videoChecks.get(v) || 0;
            if (n >= 3) continue;
            const el = findReelScroller(v);
            if (el) lockReelScroller(el);
            else videoChecks.set(v, n + 1);
        }
    }

    function visibleReelLock() {
        for (const el of document.querySelectorAll(`[${LOCK_ATTR}]`)) {
            if (el.isConnected && el.getClientRects().length > 0) return el;
        }
        return null;
    }

    // Keys that page through reels, swallowed while a locked player is on screen and the
    // key is aimed at it (page body, the player, or the dialog holding it). Shortcuts with
    // modifiers, text fields, menus, sliders and lists are left alone.
    if (config.lockReels) {
        window.addEventListener(
            'keydown',
            (e) => {
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'j', 'k'].includes(e.key)) return;
                const t = e.target;
                if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
                if (
                    t?.closest?.(
                        '[role="menu"], [role="menubar"], [role="listbox"], [role="slider"], [role="spinbutton"], ' +
                            '[role="textbox"], [role="combobox"], [role="tablist"], [role="radiogroup"], ' +
                            '[role="grid"], [role="tree"]'
                    )
                )
                    return;
                const lock = visibleReelLock();
                if (!lock) return;
                const scope = lock.closest('[role="dialog"]') || lock;
                if (t !== document.body && t !== document.documentElement && !scope.contains(t)) return;
                // A list that scrolls on its own (comments panel...) keeps its keys.
                for (let el = t; el && el !== lock && el !== scope && el !== document.body; el = el.parentElement) {
                    if (el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) {
                        return;
                    }
                }
                e.stopImmediatePropagation();
                e.preventDefault();
            },
            true
        );
    }

    // Drags on a locked player. Mobile web pages reels from pointer, touch and mouse drags
    // that it handles itself, so overflow: hidden does not stop them. While a press that started
    // on the player lasts, every move is swallowed before it reaches Instagram, so it sees the
    // press and the release with nothing in between: no swipe. The release must go through:
    // without it Instagram takes the finger as still down and holds the reel paused. The click
    // that ends a swipe (more than 10 px vertically) is swallowed, or the swipe would act as a
    // tap. Sliders (the progress bar) and lists that scroll on their own (comments) keep their
    // drags.
    if (config.lockReels) {
        let press = null; // { x, y, swipe, released, releasedAt } for the press in progress
        const point = (e) => e.touches?.[0] || e.changedTouches?.[0] || e;
        const ownsDrag = (t, lock) => {
            if (t.closest?.('[role="slider"]')) return true;
            for (let el = t; el && el !== lock; el = el.parentElement) {
                if (el.scrollHeight > el.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) {
                    return true;
                }
            }
            return false;
        };
        const onPress = (e) => {
            const lock = visibleReelLock();
            const t = e.target;
            if (press && !press.released && e.type !== 'pointerdown') return; // same press, other event family
            press = lock && t instanceof Element && lock.contains(t) && !ownsDrag(t, lock) ? point(e) : null;
            if (press) press = { x: press.clientX, y: press.clientY, swipe: false, released: false };
        };
        const swallow = (e) => {
            e.stopImmediatePropagation();
            if (e.cancelable) e.preventDefault();
        };
        const onMove = (e) => {
            if (!press || press.released) return;
            const p = point(e);
            const dx = p.clientX - press.x;
            const dy = p.clientY - press.y;
            if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) press.swipe = true;
            swallow(e);
        };
        const onRelease = (e) => {
            if (!press) return;
            if (e.type === 'click') {
                // Only the click that ends the swipe; a later click (keyboard, next tap) goes through.
                if (press.swipe && performance.now() - press.releasedAt < 500) swallow(e);
                press = null;
                return;
            }
            if (!press.released) press.releasedAt = performance.now();
            press.released = true;
        };
        for (const t of ['pointerdown', 'touchstart', 'mousedown']) window.addEventListener(t, onPress, true);
        for (const t of ['pointermove', 'touchmove', 'mousemove']) {
            window.addEventListener(t, onMove, { capture: true, passive: false });
        }
        for (const t of ['pointerup', 'pointercancel', 'touchend', 'touchcancel', 'mouseup', 'click']) {
            window.addEventListener(t, onRelease, true);
        }
    }

    // === DOM FEATURE FUNCTIONS ===

    // Tab title badge — strip "(3) Instagram" → "Instagram"
    if (config.hideTabTitleBadge) {
        const stripBadge = () => {
            if (/^\(\d+\)/.test(document.title)) {
                document.title = document.title.replace(/^\(\d+\)\s*/, '');
            }
        };
        const observeTitle = () => {
            const titleEl = document.querySelector('title');
            if (titleEl) {
                new MutationObserver(stripBadge).observe(titleEl, {
                    childList: true,
                    characterData: true,
                    subtree: true,
                });
                stripBadge();
            }
        };
        document.readyState === 'loading'
            ? document.addEventListener('DOMContentLoaded', observeTitle)
            : observeTitle();
    }

    // Mute all video elements
    function muteVideos(root) {
        if (!config.muteAutoplayVideo) return;
        (root || document).querySelectorAll('video').forEach((v) => {
            v.muted = true;
        });
    }

    // Auto-dismiss cookie / GDPR banner by clicking the decline button
    const COOKIE_DISMISS_TEXTS = new Set([
        // English
        'Decline optional cookies',
        'Only allow essential cookies',
        'Reject all',
        // German
        'Ablehnen',
        'Nur notwendige Cookies zulassen',
        'Alle ablehnen',
        // French
        'Refuser',
        'Tout refuser',
        'Refuser les cookies optionnels',
        'Autoriser uniquement les cookies essentiels',
        // Spanish
        'Rechazar',
        'Rechazar todo',
        // Italian
        'Rifiuta',
        'Rifiuta tutto',
        // Dutch
        'Weigeren',
        'Alles weigeren',
        // Portuguese
        'Recusar',
        'Recusar tudo',
        // Russian
        'Отклонить',
    ]);

    function autoDismissCookieBanner(root) {
        if (!config.autoDismissCookieBanner) return;
        // Only inside the cookie dialog itself: a bare "Refuser" / "Reject all" button elsewhere
        // on Instagram (collab invite, message request, a post whose caption says "cookie")
        // must never be clicked. The dialog must name cookies in a heading or in one of its
        // own buttons, and must not hold a post.
        for (const btn of (root || document).querySelectorAll('[role="dialog"] button, [role="alertdialog"] button')) {
            if (!COOKIE_DISMISS_TEXTS.has(btn.textContent?.trim())) continue;
            const dialog = btn.closest('[role="dialog"], [role="alertdialog"]');
            if (!dialog || dialog.querySelector('article, a[href^="/p/"], a[href*="/reel"]')) continue;
            const labels = [...dialog.querySelectorAll('h1, h2, h3, [role="heading"], button')].map(
                (el) => el.textContent || ''
            );
            if (labels.some((t) => /cookie/i.test(t))) {
                btn.click();
                console.log(`${LOG_PREFIX} Auto-dismissed cookie banner`);
                return;
            }
        }
    }

    // Hide "New Posts" / "See new posts" sticky banner
    // NOTE: Instagram renders this as a button or role="button" div. The text
    // varies ("New posts", "See new posts", "1 new post", etc.). If banners
    // still appear, open devtools, click the banner element, and share its
    // text content so we can add it here.
    function hideNewPostsBanner(root) {
        if (!config.hideNewPostsBanner) return;
        for (const el of (root || document).querySelectorAll('[role="button"], button')) {
            const text = el.textContent?.trim() || '';
            if (/^(\d+ )?new posts?$/i.test(text) || /^see new posts?$/i.test(text)) {
                const container =
                    el.closest('[style*="position: fixed"]') ||
                    el.closest('[style*="position:fixed"]') ||
                    el.parentElement;
                if (container && !container.dataset.igCleanHidden) {
                    container.style.display = 'none';
                    container.dataset.igCleanHidden = 'true';
                    console.log(`${LOG_PREFIX} Hidden "New Posts" banner`);
                }
            }
        }
    }

    // Hide "Download App" / "Open in app" banner (mobile web)
    // NOTE: The exact button text varies by region and Instagram version.
    // If the banner persists, share the button's visible text.
    function hideDownloadAppBanner(root) {
        if (!config.hideDownloadAppBanner) return;
        const TEXTS = new Set([
            'Open in app',
            'Get the app',
            'Install app',
            'Open in Instagram',
            // Mobile web: a fixed bar above the tab bar.
            'Use the app',
            'App öffnen',
            "Ouvrir dans l'app",
        ]);
        for (const el of (root || document).querySelectorAll('[role="button"], button, a')) {
            if (TEXTS.has(el.textContent?.trim())) {
                let banner = el.parentElement;
                // Walk up to find the top-level banner container (typically 2-4 levels up)
                for (let i = 0; i < 4; i++) {
                    if (!banner || banner === document.body) break;
                    // Computed: the mobile "Use the app" bar is fixed by a class, not by its style attribute.
                    if (getComputedStyle(banner).position === 'fixed' || banner.tagName === 'HEADER') break;
                    banner = banner.parentElement;
                }
                if (banner && banner !== document.body && !banner.dataset.igCleanHidden) {
                    banner.style.display = 'none';
                    banner.dataset.igCleanHidden = 'true';
                    console.log(`${LOG_PREFIX} Hidden "Download App" banner`);
                }
            }
        }
    }

    // Hide "Boost Post" / Professional Dashboard upsell buttons
    // NOTE: These appear on post cards. The text varies; add more variants if
    // you still see upsell buttons after enabling this.
    const BOOST_TEXTS = new Set([
        'Boost post',
        'Boost Post',
        'Boost reel',
        'Boost Reel',
        'View professional dashboard',
        'View Professional Dashboard',
        'Get more reach',
        'Promote',
    ]);

    function hideBoostButtons(root) {
        if (!config.hideBoostButtons) return;
        for (const el of (root || document).querySelectorAll('[role="button"], button')) {
            if (BOOST_TEXTS.has(el.textContent?.trim()) && !el.dataset.igCleanHidden) {
                el.style.display = 'none';
                el.dataset.igCleanHidden = 'true';
            }
        }
    }

    // Hide Stories bar — targets the stable data-pagelet attribute on the tray container
    function hideStoriesBar() {
        if (!config.hideStoriesBar) return;
        const tray = document.querySelector('[data-pagelet="story_tray"]');
        if (tray && !tray.dataset.igCleanHidden) {
            tray.style.display = 'none';
            tray.dataset.igCleanHidden = 'true';
            console.log(`${LOG_PREFIX} Hidden Stories bar`);
        }
    }

    // Run all DOM scan features
    function runDomFeatures(root) {
        autoDismissCookieBanner(root);
        hideNewPostsBanner(root);
        hideDownloadAppBanner(root);
        hideBoostButtons(root);
        muteVideos(root);
        hideSuggestedProfileCards(root);
    }

    // Page-wide checks: once per batch of DOM changes, never once per added node.
    function runPageFeatures() {
        pauseExploreGridVideos();
        lockReelPlayers();
    }

    // === SESSION POST LIMIT ===
    // Feed posts are counted once each (by shortcode) for the whole tab: the count survives a
    // reload (the Home button reloads the page) and a post the virtualized feed remounts when
    // scrolling back is not counted twice. Grids (Explore search, tags, profiles) hold no
    // <article> and are not counted.
    const SEEN_POSTS_KEY = 'ig_clean_seen_posts';
    const seenPosts = (() => {
        try {
            const stored = JSON.parse(sessionStorage.getItem(SEEN_POSTS_KEY));
            return new Set(Array.isArray(stored) ? stored.filter((c) => typeof c === 'string') : []);
        } catch (_) {
            return new Set();
        }
    })();
    let uncodedPosts = 0; // articles without a post link: counted, but cannot be deduplicated
    let limitShown = false;

    function postCode(article) {
        for (const a of article.querySelectorAll('a[href*="/p/"], a[href*="/reel"]')) {
            const m = a.getAttribute('href').match(/\/(?:p|reels?)\/([A-Za-z0-9_-]+)\//);
            if (m && m[1] !== 'audio') return m[1];
        }
        return null;
    }

    function checkSessionLimit(article) {
        const limit = config.sessionPostLimit;
        if (!limit || limit <= 0 || limitShown) return;
        const code = postCode(article);
        if (code) {
            if (seenPosts.has(code)) return;
            seenPosts.add(code);
            try {
                sessionStorage.setItem(SEEN_POSTS_KEY, JSON.stringify([...seenPosts]));
            } catch (_) {}
        } else {
            uncodedPosts++;
        }
        if (seenPosts.size + uncodedPosts >= limit) {
            limitShown = true;
            showSessionLimitWall(limit);
        }
    }

    let limitWall = null; // { overlay, close }

    // Removes the wall without resetting the count: the next new feed post brings it back.
    function closeSessionLimitWall() {
        if (!limitWall) return;
        limitWall.close();
        limitWall = null;
        limitShown = false;
    }

    function showSessionLimitWall(limit) {
        const overlay = document.createElement('div');
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'ig-clean-limit-title');
        overlay.style.cssText =
            'position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.95);z-index:99999;display:flex;flex-direction:column;justify-content:center;align-items:center;font-family:-apple-system,sans-serif;';

        const box = document.createElement('div');
        box.style.cssText = 'text-align:center;color:white;padding:32px;max-width:320px;';

        const heading = document.createElement('h2');
        heading.id = 'ig-clean-limit-title';
        heading.textContent = `${limit} posts.`;
        heading.style.cssText = 'margin:0 0 8px;font-size:28px;font-weight:700;';

        const sub = document.createElement('p');
        sub.textContent = "You set a limit. That's probably enough.";
        sub.style.cssText = 'color:#aaa;margin:0 0 32px;font-size:16px;line-height:1.5;';

        // Messages and Search stay reachable without resetting the count.
        const exitBtn = (label, url) => {
            const b = document.createElement('button');
            b.textContent = label;
            b.style.cssText =
                'padding:12px 24px;background:#fff;color:#000;border:0;border-radius:10px;font-size:15px;font-weight:600;cursor:pointer;display:block;width:100%;margin-bottom:10px;';
            b.addEventListener('click', () => {
                closeSessionLimitWall();
                window.location.assign(url);
            });
            return b;
        };
        const messagesBtn = exitBtn('Messages', '/direct/inbox/');
        const searchBtn = exitBtn('Search', '/explore/');

        const continueBtn = document.createElement('button');
        continueBtn.textContent = 'Keep scrolling anyway';
        continueBtn.style.cssText =
            'padding:12px 24px;background:transparent;color:#666;border:1px solid #444;border-radius:10px;font-size:14px;cursor:pointer;display:block;width:100%;margin-top:22px;';
        continueBtn.addEventListener('click', () => {
            closeSessionLimitWall();
            seenPosts.clear();
            uncodedPosts = 0;
            try {
                sessionStorage.removeItem(SEEN_POSTS_KEY);
            } catch (_) {}
        });

        box.appendChild(heading);
        box.appendChild(sub);
        box.appendChild(messagesBtn);
        box.appendChild(searchBtn);
        box.appendChild(continueBtn);
        overlay.appendChild(box);

        // Everything behind the wall is inert (no Tab to a Like or Follow button hidden behind
        // it), including what Instagram adds to <body> while the wall is up. Videos stop.
        const inerted = [];
        const makeInert = (el) => {
            if (el !== overlay && !el.inert) {
                el.inert = true;
                inerted.push(el);
            }
        };
        for (const c of document.body.children) makeInert(c);
        const bodyWatch = new MutationObserver((ms) => {
            for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) makeInert(n);
        });
        bodyWatch.observe(document.body, { childList: true });
        for (const v of document.querySelectorAll('video')) v.pause();

        document.body.appendChild(overlay);
        messagesBtn.focus();
        limitWall = {
            overlay,
            close: () => {
                bodyWatch.disconnect();
                for (const el of inerted) el.inert = false;
                overlay.remove();
            },
        };
        console.log(`${LOG_PREFIX} Session limit of ${limit} posts reached.`);
    }

    // === VISUAL BLUR FALLBACK ===

    const SPONSORED_LABELS = new Set([
        'Sponsored',
        'Sponzorováno',
        'Patrocinado',
        'Sponsorisé',
        'Gesponsert',
        'Sponsorizzato',
        'Gesponsord',
        'Sponsrad',
        'Sponsorowane',
        'Реклама',
        'مُموَّل',
        '광고',
        'スポンサー',
        '赞助内容',
        '贊助內容',
        'Berbayar',
    ]);

    const SUGGESTED_LABELS = new Set([
        'Suggested for you',
        'Suggested posts',
        'Navrhované pro vás',
        'Návrhy pro vás',
        'Sugeridas para ti',
        'Publicaciones sugeridas',
        'Suggestions pour vous',
        'Vorgeschlagene Beiträge',
        'Suggeriti per te',
        'Voorgesteld voor jou',
        'Föreslagna för dig',
        'Sugerowane dla ciebie',
        'Рекомендации для вас',
        'Sugestões para você',
        'اقتراحات لك',
        '회원님을 위한 추천',
        'あなたへのおすすめ',
        '为您推荐',
        'Disarankan untuk Anda',
        'Follow',
        'Sledovat',
        'Seguir',
        'Suivre',
        'Folgen',
        'Seguire',
        'Volgen',
        '팔로우',
        'フォロー',
        '关注',
    ]);

    const FOLLOW_LABELS = new Set([
        'Follow',
        'Sledovat',
        'Seguir',
        'Suivre',
        'Folgen',
        'Seguire',
        'Volgen',
        '팔로우',
        'フォロー',
        '关注',
    ]);

    const processedArticles = new WeakSet();

    // A post of the home feed, as opposed to a post opened from a profile, a search or a link
    // (a dialog over the page, or a /p/ page). Only feed posts are counted for the post limit,
    // and only there does a "Follow" button mean a suggested post: a post opened from the
    // profile of an account you don't follow has the same button in its header.
    function isFeedArticle(article) {
        return window.location.pathname === '/' && !article.closest('[role="dialog"]');
    }

    function processArticle(article) {
        if (processedArticles.has(article)) return;
        processedArticles.add(article);

        const inFeed = isFeedArticle(article);
        if (inFeed) checkSessionLimit(article);

        if (article.querySelector('a[href^="https://www.facebook.com/ads/"]')) {
            if (config.blurSponsored) {
                blurArticle(article, 'ad-link');
                return;
            }
        }

        for (const el of article.querySelectorAll('span, a, div[role="button"], button')) {
            const text = el.textContent?.trim();
            if (!text) continue;

            if (SPONSORED_LABELS.has(text) && config.blurSponsored) {
                blurArticle(article, `Sponsored ("${text}")`);
                return;
            }

            if (SUGGESTED_LABELS.has(text) && inFeed) {
                if (FOLLOW_LABELS.has(text)) {
                    const isButton =
                        el.getAttribute('role') === 'button' ||
                        el.tagName === 'BUTTON' ||
                        el.closest('[role="button"]');
                    if (!isButton) continue;
                }
                if (config.blurSuggested) {
                    blurArticle(article, `Suggested ("${text}")`);
                    return;
                }
            }
        }

        if (config.hideBoostButtons) hideBoostButtons(article);
    }

    function blurArticle(article, reason) {
        if (!article.classList.contains('ig-clean-blurred')) {
            article.classList.add('ig-clean-blurred');
            article.style.position = 'relative';
            console.log(`${LOG_PREFIX} Blurred: ${reason}`);
        }
    }

    function scanForAdsInDOM(root) {
        (root || document).querySelectorAll('article').forEach(processArticle);
        hideSuggestedProfileCards(root);
    }

    function hideSuggestedProfileCards(root) {
        if (!config.removeSuggested) return;
        for (const a of (root || document).querySelectorAll('a[href="/explore/people/"]')) {
            // The widget is in the right sidebar, not the feed.
            // Structure: outer column → [account-switcher | suggested-section | footer]
            // Walk up from the "See all" anchor until the parent also has a sibling containing
            // the footer nav (identified by the stable about.instagram.com link).
            let el = a;
            while (el && el !== document.body) {
                const parent = el.parentElement;
                if (!parent) break;
                if ([...parent.children].some((c) => c !== el && c.querySelector('a[href*="about.instagram.com"]'))) {
                    if (!el.dataset.igHidden) {
                        el.dataset.igHidden = '1';
                        el.style.display = 'none';
                        console.log(`${LOG_PREFIX} Hidden: Suggested for you sidebar section`);
                    }
                    break;
                }
                el = parent;
            }
        }
    }

    // === STARTUP SCANS ===
    const runInitialScans = () => {
        setTimeout(() => {
            scanForAdsInDOM(document);
            runDomFeatures(document);
            runPageFeatures();
            hideSidebarItems();
            hideStoriesBar();
        }, 1500);
        setTimeout(() => {
            scanForAdsInDOM(document);
            runDomFeatures(document);
            runPageFeatures();
            hideSidebarItems();
        }, 3500);
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', runInitialScans);
    } else {
        runInitialScans();
    }

    // === OBSERVERS ===
    // Added nodes are collected across callbacks: upstream only processed the first batch
    // of each 500 ms window, so posts were missed (and the post limit undercounted).
    const pendingNodes = new Set();
    const feedObserver = new MutationObserver((mutations) => {
        for (const m of mutations) {
            for (const node of m.addedNodes) {
                if (node.nodeType === 1) pendingNodes.add(node);
            }
        }
        if (feedObserver.scheduled) return;
        feedObserver.scheduled = true;
        setTimeout(() => {
            try {
                const nodes = [...pendingNodes];
                pendingNodes.clear();
                for (const node of nodes) {
                    if (!node.isConnected) continue;
                    try {
                        if (node.tagName === 'ARTICLE') {
                            processArticle(node);
                        } else {
                            scanForAdsInDOM(node);
                            runDomFeatures(node);
                        }
                    } catch (e) {
                        console.error(`${LOG_PREFIX} DOM scan error:`, e);
                    }
                }
                runPageFeatures();
            } finally {
                feedObserver.scheduled = false;
            }
        }, 500);
    });

    const sidebarObserver = new MutationObserver(() => {
        if (sidebarObserver.scheduled) return;
        sidebarObserver.scheduled = true;
        setTimeout(() => {
            try {
                hideSidebarItems();
            } finally {
                sidebarObserver.scheduled = false;
            }
        }, 500);
    });

    let observedMain = null;
    const startObservers = () => {
        const mainContainer = document.querySelector('main') || document.body;
        observedMain = mainContainer;
        feedObserver.observe(mainContainer, { childList: true, subtree: true });

        const sidebar =
            document.querySelector('nav[role="navigation"]') ||
            document.querySelector('div[role="navigation"]')?.closest('div');
        if (sidebar) sidebarObserver.observe(sidebar, { childList: true, subtree: true });

        console.log(`${LOG_PREFIX} Observers started`);
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startObservers);
    } else {
        setTimeout(startObservers, 100);
    }

    // === SPA NAVIGATION HOOK ===
    // Instagram uses pushState/replaceState/popState for routing. On any of these, React
    // replaces <main> and <nav> entirely, so the existing observer references become detached.
    // Re-run scans and restart observers after every client-side navigation.
    // Rescans are debounced: Instagram fires replaceState often, and each rescan schedules two
    // whole-document passes.
    // History calls that leave the URL unchanged are ignored: Instagram fires many, and each one
    // used to push the rescan back, leaving the observers on a detached <main>.
    let navRescanTimer = 0;
    const onSpaNavigate = () => {
        const url = window.location.pathname + window.location.search;
        if (url === lastUrl) return;
        lastUrl = url;
        const path = window.location.pathname;
        updateExploreRoute();
        if (isBlockedPath(path)) window.location.replace(homeUrl());
        if (path !== '/') closeSessionLimitWall();
        clearTimeout(navRescanTimer);
        navRescanTimer = setTimeout(() => {
            feedObserver.disconnect();
            sidebarObserver.disconnect();
            startObservers();
            runInitialScans();
        }, 800);
    };

    window.addEventListener('popstate', onSpaNavigate);
    // pushState/replaceState, announced by the data layer from whichever world it runs in.
    window.addEventListener(NAV_EVENT, onSpaNavigate);

    // Safety net for navigations the history hooks miss (Navigation API, another world):
    // a cheap path check, plus the reel player scan (the player may mount outside <main>,
    // where the feed observer does not look).
    let lastUrl = window.location.pathname + window.location.search;
    setInterval(() => {
        if (window.location.pathname + window.location.search !== lastUrl) onSpaNavigate();
        // React replaced <main> without a URL change the hooks could see: follow the new one.
        if (observedMain && observedMain !== (document.querySelector('main') || document.body)) {
            feedObserver.disconnect();
            sidebarObserver.disconnect();
            startObservers();
            runInitialScans();
        }
        lockReelPlayers();
    }, 500);

    // Home button / logo: Instagram navigates in-app to "/", which is the "For you" feed.
    // The URL cannot be used for this (closing a reel also sets "/" while the Following feed
    // stays on screen), so the click itself is turned into a load of the Following feed.
    if (config.redirectToFollowing) {
        document.addEventListener(
            'click',
            (e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                const a = e.target?.closest?.('a[href="/"]');
                if (!a) return;
                e.preventDefault();
                e.stopImmediatePropagation();
                window.location.assign('/?variant=following');
            },
            true
        );
    }

    // Watch document.body directly for cookie/modal dialogs — they are appended
    // outside <main> so the feed observer misses them.
    const startBodyObserver = () => {
        new MutationObserver(() => autoDismissCookieBanner(document)).observe(document.body, { childList: true });
    };
    document.readyState === 'loading'
        ? document.addEventListener('DOMContentLoaded', startBodyObserver)
        : startBodyObserver();
})();
