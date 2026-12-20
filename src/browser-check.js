/*
 * Served as /browser-check.js; vite.config.js writes it at build time with
 * LEGACY_STYLESHEETS filled in. Runs as a deferred classic script (after
 * parsing, never blocking it) in every browser, including IE and the IE
 * "compatibility mode" of 360/QQ/Sogou browsers, so it is plain ES5.
 * 1. Browsers without CSS cascade layers (Chrome < 99, Safari < 15.4) drop
 *    the whole stylesheet; they get its layer-free copy, placed before it so
 *    the cascade stays as it was.
 * 2. If the app has not started a while after the page loaded (old engine,
 *    blocked script), the loading text becomes a clear message instead of a
 *    blank page.
 */
/* global __LEGACY_STYLESHEETS__ */
(function () {
    'use strict';
    // { "/assets/index-<hash>.css": "/assets/index-<hash>.legacy-<hash>.css" }
    var LEGACY_STYLESHEETS = __LEGACY_STYLESHEETS__;
    try {
        if (!window.CSSLayerBlockRule) {
            var links = document.querySelectorAll('link[rel="stylesheet"]');
            for (var i = 0; i < links.length; i += 1) {
                var legacyHref = LEGACY_STYLESHEETS[links[i].getAttribute('href') || ''];
                if (typeof legacyHref === 'string') {
                    var legacy = document.createElement('link');
                    legacy.rel = 'stylesheet';
                    legacy.href = legacyHref;
                    links[i].parentNode.insertBefore(legacy, links[i]);
                }
            }
        }
    } catch (error) { /* styles are a nicety here; the message below still works */ }

    // The race arena (/race/<id>) is its own system: until the app starts it
    // shows the arena's white spinner (simulation.css) instead of the text.
    try {
        var bootNotice = document.getElementById('mcgo-boot-notice');
        if (bootNotice && /^\/race\/[A-Za-z0-9-]+\/?$/.test(location.pathname)) {
            while (bootNotice.firstChild) bootNotice.removeChild(bootNotice.firstChild);
            var spinner = document.createElement('div');
            spinner.className = 'sim-race-loading';
            spinner.setAttribute('role', 'status');
            spinner.setAttribute('aria-label', '正在进入');
            if (document.createElementNS) {
                var ns = 'http://www.w3.org/2000/svg';
                var svg = document.createElementNS(ns, 'svg');
                svg.setAttribute('viewBox', '25 25 50 50');
                svg.setAttribute('aria-hidden', 'true');
                var circle = document.createElementNS(ns, 'circle');
                circle.setAttribute('cx', '50');
                circle.setAttribute('cy', '50');
                circle.setAttribute('r', '20');
                circle.setAttribute('fill', 'none');
                svg.appendChild(circle);
                spinner.appendChild(svg);
            }
            bootNotice.appendChild(spinner);
        }
    } catch (error) { /* the plain loading text stays */ }

    function showUnsupported() {
        if (window.__mcgoStarted) return;
        var root = document.getElementById('root');
        var notice = document.getElementById('mcgo-boot-notice');
        if (!root || !notice || !root.contains(notice)) return;
        while (notice.firstChild) notice.removeChild(notice.firstChild);
        var title = document.createElement('strong');
        title.style.cssText = 'display:block;font-size:18px;margin-bottom:8px;color:#0f172a';
        title.appendChild(document.createTextNode('页面没能在当前浏览器中运行'));
        notice.appendChild(title);
        notice.appendChild(document.createTextNode('如果使用 360、QQ、搜狗等浏览器，请点击地址栏右侧的图标切换到“极速模式”；'
            + '或升级浏览器，推荐使用新版 Chrome、Edge 或 Firefox。'));
        notice.appendChild(document.createElement('br'));
        notice.appendChild(document.createElement('br'));
        var reload = document.createElement('a');
        reload.href = location.pathname + location.search;
        reload.style.color = '#4f46e5';
        reload.appendChild(document.createTextNode('重新加载页面'));
        notice.appendChild(reload);
    }
    function scheduleCheck() { window.setTimeout(showUnsupported, 6000); }
    if (document.readyState === 'complete') scheduleCheck();
    else if (window.addEventListener) window.addEventListener('load', scheduleCheck);
    else if (window.attachEvent) window.attachEvent('onload', scheduleCheck);
}());
