// InstantWiki AI — content script
// Drag text -> floating "I" button -> streaming explanation popup.
(() => {
    if (window.__iwikiInjected) return;
    window.__iwikiInjected = true;

    const DEFAULTS = {
        authMode: "apiKey",
        apiKey: "",
        model: "gpt-5.5",
        reasoningEffort: "low",
        answerLevel: "basic",
    };
    const MAX_SELECTION = 2000;
    const MAX_CONTEXT = 6000;

    // Localized UI strings and language data (locales/), loaded by src/i18n.js
    // which the manifest injects before this script.
    const t = (key, params) => IWikiI18n.t(key, params);
    const i18nReady = IWikiI18n.init();

    // Language defaults come from locales/languages.csv, so build them at call
    // time; getSettings() runs only after i18nReady resolves.
    function currentDefaults() {
        return Object.assign({}, DEFAULTS, {
            uiLanguage: IWikiI18n.detectLanguageCode(),
            language: IWikiI18n.detectIsoLanguageCode(),
        });
    }

    const BTN_SVG = `
<svg viewBox="0 0 32 32" width="30" height="30" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <defs>
    <linearGradient id="iwiki-g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#618764"/>
      <stop offset="1" stop-color="#2B5748"/>
    </linearGradient>
  </defs>
  <rect x="1.5" y="1.5" width="29" height="29" rx="9" fill="url(#iwiki-g)" stroke="#9CB080" stroke-width="1"/>
  <text x="16" y="22.5" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="19" font-weight="700" fill="#ffffff">I</text>
</svg>`.trim();

    const BADGE_SVG = `
<svg viewBox="0 0 32 32" width="22" height="22" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <rect x="1.5" y="1.5" width="29" height="29" rx="9" fill="#9CB080"/>
  <text x="16" y="23" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="19" font-weight="700" fill="#273338">I</text>
</svg>`.trim();

    // -------------------------------------------------------------------------
    // Shadow host
    // -------------------------------------------------------------------------
    const host = document.createElement("div");
    host.id = "iwiki-host";
    // Viewport overlay; scroll anchoring below moves popups with page content.
    host.style.cssText =
        "position:fixed;top:0;left:0;width:0;height:0;pointer-events:none;z-index:2147483647;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = CSS();
    shadow.appendChild(style);
    (document.documentElement || document.body).appendChild(host);

    // Floating button
    const button = document.createElement("button");
    button.className = "iwiki-btn";
    button.type = "button";
    button.title = "InstantWiki — explain concept";
    i18nReady.then(() => {
        button.title = t("popup.button_title");
    });
    button.innerHTML = BTN_SVG;
    shadow.appendChild(button);

    let selectionInfo = null; // { text, rect, anchorNode }
    let activePopup = null;
    let currentPort = null;

    // -------------------------------------------------------------------------
    // Selection handling
    // -------------------------------------------------------------------------
    document.addEventListener("mouseup", (e) => {
        if (e.composedPath && e.composedPath().includes(host)) return; // inside our UI
        setTimeout(() => {
            const sel = window.getSelection();
            const text = sel ? sel.toString().trim() : "";
            if (!text || text.length < 1 || sel.rangeCount === 0) return;
            const rect = sel.getRangeAt(0).getBoundingClientRect();
            if (!rect || (rect.width === 0 && rect.height === 0)) return;
            selectionInfo = {
                text: text.slice(0, MAX_SELECTION),
                rect: {
                    left: rect.left,
                    right: rect.right,
                    top: rect.top,
                    bottom: rect.bottom,
                },
                anchorNode: sel.getRangeAt(0).commonAncestorContainer,
            };
            showButton(e.clientX, e.clientY);
        }, 0);
    });

    document.addEventListener("mousedown", (e) => {
        if (e.composedPath && e.composedPath().includes(host)) return; // clicks on our UI
        hideButton();
        closePopup();
    });

    document.addEventListener("scroll", onPageScroll, true);
    window.addEventListener("scroll", onPageScroll, { passive: true });
    window.addEventListener("resize", () => {
        hideButton();
        closePopup();
    });
    document.addEventListener("keydown", (e) => {
        if (e.key === "Escape") {
            hideButton();
            closePopup();
        }
    });

    // Prevent the button press from clearing the page selection.
    button.addEventListener("mousedown", (e) => e.preventDefault());
    button.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (selectionInfo) openPopup(selectionInfo);
    });

    function showButton(clientX, clientY) {
        const x = Math.max(8, Math.min(clientX + 8, window.innerWidth - 42));
        const y = Math.max(8, Math.min(clientY + 8, window.innerHeight - 42));
        button.style.left = x + "px";
        button.style.top = y + "px";
        button.classList.add("visible");
    }

    function onPageScroll() {
        hideButton();
        syncPopupToScrollAnchor();
    }

    function hideButton() {
        button.classList.remove("visible");
    }

    // -------------------------------------------------------------------------
    // Popup
    // -------------------------------------------------------------------------
    async function openPopup(info) {
        hideButton();
        closePopup();

        await i18nReady; // popup strings come from the CSV
        const settings = await getSettings();
        IWikiI18n.setLocale(settings.uiLanguage);
        const popup = buildPopup(info.text, settings.model);
        shadow.appendChild(popup.root);
        activePopup = popup;
        positionPopup(popup, info.rect, info.anchorNode);

        if (settings.settingsError) {
            popup.setError(settings.settingsError);
            return;
        }

        const authMode = settings.authMode || "apiKey";
        if (authMode === "chatgpt") {
            const res = await sendMessage({ type: "oauthStatus" });
            if (activePopup !== popup) return; // popup closed while awaiting
            if (!res || !res.ok || !res.status || !res.status.loggedIn) {
                popup.showSettingsNeeded("chatgpt");
                return;
            }
        } else if (!settings.apiKey) {
            popup.showSettingsNeeded("apiKey");
            return;
        }
        runStream(info, popup);
    }

    function runStream(info, popup) {
        popup.setLoading();
        let context;
        try {
            context = gatherContext(info.text);
        } catch (err) {
            popup.setError(
                String((err && err.message) || err || t("error.unknown")),
            );
            return;
        }
        let port;
        try {
            port = chrome.runtime.connect({ name: "iwiki-stream" });
        } catch (err) {
            popup.setError(t("popup.connect_failed"));
            return;
        }
        currentPort = port;
        let acc = "";

        port.onMessage.addListener((msg) => {
            if (!msg) return;
            if (msg.type === "delta") {
                acc += msg.delta;
                popup.setContent(acc);
            } else if (msg.type === "done") {
                popup.finish(acc);
                cleanup();
            } else if (msg.type === "error") {
                popup.setError(msg.error);
                cleanup();
            }
        });
        port.onDisconnect.addListener(cleanup);

        function cleanup() {
            if (currentPort === port) currentPort = null;
            try {
                port.disconnect();
            } catch (_) {}
        }

        popup.onRegenerate(() => {
            try {
                port.disconnect();
            } catch (_) {}
            runStream(info, popup);
        });

        port.postMessage({ type: "explain", text: info.text, context });
    }

    function closePopup() {
        if (currentPort) {
            try {
                currentPort.disconnect();
            } catch (_) {}
            currentPort = null;
        }
        if (activePopup) {
            activePopup.root.remove();
            activePopup = null;
        }
    }

    function buildPopup(term, model) {
        const root = document.createElement("div");
        root.className = "iwiki-popup";
        root.innerHTML = `
      <div class="iwiki-head">
        <span class="iwiki-badge">${BADGE_SVG}</span>
        <div class="iwiki-titles">
          <div class="iwiki-title">InstantWiki</div>
          <div class="iwiki-term"></div>
        </div>
        <button class="iwiki-close" type="button" title="${escapeHtml(t("popup.close"))}" aria-label="${escapeHtml(t("popup.close"))}">
          <svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
        </button>
      </div>
      <div class="iwiki-body"></div>
      <div class="iwiki-foot">
        <span class="iwiki-model"></span>
        <button class="iwiki-regen" type="button" hidden>
          <svg viewBox="0 0 24 24" width="14" height="14"><path d="M20 11a8 8 0 10-2.3 5.6M20 5v6h-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
          ${escapeHtml(t("popup.regenerate"))}
        </button>
      </div>`;

        root.querySelector(".iwiki-term").textContent = term;
        root.querySelector(".iwiki-model").textContent = model;
        const head = root.querySelector(".iwiki-head");
        const body = root.querySelector(".iwiki-body");
        const regen = root.querySelector(".iwiki-regen");

        let regenHandler = null;
        let autoScroll = true;
        body.addEventListener("scroll", () => {
            autoScroll =
                body.scrollHeight - body.scrollTop - body.clientHeight < 24;
        });

        function scrollIfNeeded() {
            if (autoScroll) body.scrollTop = body.scrollHeight;
        }

        const popup = {
            root,
            scrollAnchor: null,
            setLoading() {
                regen.hidden = true;
                body.innerHTML =
                    '<div class="iwiki-loading"><span></span><span></span><span></span></div>';
            },
            setContent(markdown) {
                body.innerHTML =
                    renderMarkdown(markdown) +
                    '<span class="iwiki-cursor"></span>';
                scrollIfNeeded();
            },
            finish(markdown) {
                body.innerHTML =
                    renderMarkdown(markdown) ||
                    `<p class="iwiki-muted">${escapeHtml(t("popup.empty_response"))}</p>`;
                regen.hidden = false;
                scrollIfNeeded();
            },
            setError(message) {
                body.innerHTML = `<div class="iwiki-error"><strong>${escapeHtml(t("popup.error_title"))}</strong><div>${escapeHtml(
                    message || t("error.unknown"),
                )}</div></div>`;
                regen.hidden = false;
            },
            showSettingsNeeded(mode) {
                const reason =
                    mode === "chatgpt"
                        ? t("popup.need_chatgpt_login")
                        : t("popup.need_api_key");
                body.innerHTML =
                    `<div class="iwiki-error"><strong>${escapeHtml(t("popup.settings_needed"))}</strong>` +
                    `<div>${escapeHtml(reason)}</div></div>` +
                    `<button class="iwiki-open-settings" type="button">${escapeHtml(t("popup.open_settings"))}</button>`;
                body.querySelector(".iwiki-open-settings").addEventListener(
                    "click",
                    () => {
                        chrome.runtime.sendMessage({ type: "openOptions" });
                    },
                );
            },
            onRegenerate(handler) {
                regenHandler = handler;
                regen.onclick = () => {
                    if (regenHandler) regenHandler();
                };
            },
        };

        root.querySelector(".iwiki-close").addEventListener(
            "click",
            closePopup,
        );
        makePopupDraggable(popup, head);
        // Keep clicks inside from bubbling to document handlers in odd embeds.
        root.addEventListener("mousedown", (e) => e.stopPropagation());

        return popup;
    }
    // `rect` is in viewport coordinates (getBoundingClientRect). The popup is
    // rendered in viewport coordinates, then re-positioned on every scroll using
    // the selected node's scroll containers. This keeps it attached to the same
    // site/content position even on pages with internal scrollers.
    function positionPopup(popup, rect, anchorNode) {
        const el = popup.root;
        const gap = 8;
        const edge = 8;
        const PREFERRED = 460;
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const width = Math.min(360, Math.max(220, vw - edge * 2));
        const roomBelow = vh - rect.bottom - gap - edge;
        const roomAbove = rect.top - gap - edge;
        const placeBelow = roomBelow >= roomAbove;
        const available = placeBelow ? roomBelow : roomAbove;
        const maxH = Math.max(
            140,
            Math.min(PREFERRED, Math.max(available, vh - edge * 2)),
        );

        el.style.width = width + "px";
        el.style.maxHeight = Math.round(Math.min(maxH, vh - edge * 2)) + "px";
        el.style.transform = "none";

        const left = rect.left;
        const top = placeBelow
            ? rect.bottom + gap
            : rect.top - gap - Math.min(PREFERRED, maxH);

        setPopupViewportPosition(
            el,
            left,
            top,
            Math.min(maxH, vh - edge * 2),
            true,
        );
        popup.scrollAnchor = createScrollAnchor(anchorNode, el);
    }

    function makePopupDraggable(popup, head) {
        const root = popup.root;
        let drag = null;

        head.addEventListener("pointerdown", (e) => {
            if (e.button != null && e.button !== 0) return;
            if (
                e.target &&
                e.target.closest &&
                e.target.closest(".iwiki-close")
            )
                return;
            const rect = root.getBoundingClientRect();
            drag = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
            root.classList.add("dragging");
            popup.scrollAnchor = null;
            try {
                head.setPointerCapture(e.pointerId);
            } catch (_) {}
            e.preventDefault();
            e.stopPropagation();
        });

        head.addEventListener("pointermove", (e) => {
            if (!drag) return;
            setPopupViewportPosition(
                root,
                e.clientX - drag.dx,
                e.clientY - drag.dy,
                null,
                true,
            );
            e.preventDefault();
            e.stopPropagation();
        });

        const stopDrag = (e) => {
            if (!drag) return;
            drag = null;
            root.classList.remove("dragging");
            popup.scrollAnchor = createScrollAnchor(
                selectionInfo && selectionInfo.anchorNode,
                root,
            );
            try {
                head.releasePointerCapture(e.pointerId);
            } catch (_) {}
            e.preventDefault();
            e.stopPropagation();
        };
        head.addEventListener("pointerup", stopDrag);
        head.addEventListener("pointercancel", stopDrag);
    }

    function createScrollAnchor(anchorNode, el) {
        const rect = el.getBoundingClientRect();
        const parents = getScrollParents(anchorNode);
        return {
            left: rect.left,
            top: rect.top,
            parents,
            scrolls: parents.map(readScrollPosition),
        };
    }

    function syncPopupToScrollAnchor() {
        if (!activePopup || !activePopup.scrollAnchor) return;
        const anchor = activePopup.scrollAnchor;
        let dx = 0;
        let dy = 0;
        for (let i = 0; i < anchor.parents.length; i++) {
            const current = readScrollPosition(anchor.parents[i]);
            const initial = anchor.scrolls[i];
            dx += current.x - initial.x;
            dy += current.y - initial.y;
        }
        setPopupViewportPosition(
            activePopup.root,
            anchor.left - dx,
            anchor.top - dy,
            null,
            false,
        );
    }

    function getScrollParents(node) {
        const parents = [window];
        let el =
            node && node.nodeType === Node.ELEMENT_NODE
                ? node
                : node && node.parentElement;
        while (el && el !== document.documentElement && el !== document.body) {
            const style = getComputedStyle(el);
            const overflow = `${style.overflow}${style.overflowX}${style.overflowY}`;
            const scrollable =
                /(auto|scroll|overlay)/.test(overflow) &&
                (el.scrollHeight > el.clientHeight ||
                    el.scrollWidth > el.clientWidth);
            if (scrollable) parents.push(el);
            el = el.parentElement;
        }
        return parents;
    }

    function readScrollPosition(scroller) {
        if (scroller === window)
            return { x: window.scrollX, y: window.scrollY };
        return { x: scroller.scrollLeft, y: scroller.scrollTop };
    }

    function setPopupViewportPosition(
        el,
        left,
        top,
        assumedHeight,
        clampToViewport,
    ) {
        const edge = 8;
        const rect = el.getBoundingClientRect();
        const width = rect.width || parseFloat(el.style.width) || 360;
        const height =
            assumedHeight ||
            rect.height ||
            parseFloat(el.style.maxHeight) ||
            460;
        let nextLeft = left;
        let nextTop = top;

        if (clampToViewport) {
            const maxLeft = Math.max(edge, window.innerWidth - width - edge);
            const maxTop = Math.max(edge, window.innerHeight - height - edge);
            nextLeft = Math.min(Math.max(edge, left), maxLeft);
            nextTop = Math.min(Math.max(edge, top), maxTop);
        }

        el.style.left = Math.round(nextLeft) + "px";
        el.style.top = Math.round(nextTop) + "px";
        el.style.transform = "none";
    }
    // -------------------------------------------------------------------------
    // Page context
    // -------------------------------------------------------------------------
    function gatherContext(selected) {
        const title = document.title || "";
        const metaEl = document.querySelector('meta[name="description"]');
        const metaDesc = metaEl ? metaEl.getAttribute("content") || "" : "";

        let bodyText = "";
        try {
            bodyText = document.body ? document.body.innerText || "" : "";
        } catch (_) {
            bodyText = document.documentElement
                ? document.documentElement.textContent || ""
                : "";
        }
        bodyText = String(bodyText)
            .replace(/[ \t]+\n/g, "\n")
            .replace(/\n{3,}/g, "\n\n")
            .trim();

        if (bodyText.length > MAX_CONTEXT) {
            const idx = bodyText.indexOf(selected);
            if (idx >= 0) {
                const start = Math.max(0, idx - Math.floor(MAX_CONTEXT / 2));
                bodyText =
                    (start > 0 ? "…" : "") +
                    bodyText.slice(start, start + MAX_CONTEXT) +
                    (start + MAX_CONTEXT < bodyText.length ? "…" : "");
            } else {
                bodyText = bodyText.slice(0, MAX_CONTEXT) + "…";
            }
        }
        return {
            title,
            url: location.href,
            metaDesc: metaDesc.slice(0, 400),
            bodyText,
        };
    }

    function getSettings() {
        return new Promise((resolve) => {
            const fallback = currentDefaults();
            try {
                if (
                    typeof chrome === "undefined" ||
                    !chrome.storage ||
                    !chrome.storage.local
                ) {
                    fallback.settingsError = t("popup.connect_failed");
                    resolve(fallback);
                    return;
                }
                chrome.storage.local.get("iwiki_settings", (d) => {
                    const lastError =
                        chrome.runtime && chrome.runtime.lastError;
                    if (lastError) {
                        fallback.settingsError =
                            lastError.message || t("popup.connect_failed");
                        resolve(fallback);
                        return;
                    }
                    const raw = d && d.iwiki_settings ? d.iwiki_settings : {};
                    const settings = Object.assign({}, fallback, raw);
                    settings.uiLanguage =
                        IWikiI18n.normalizeLanguageCode(settings.uiLanguage) ||
                        fallback.uiLanguage;
                    settings.language =
                        IWikiI18n.normalizeIsoLanguageCode(
                            settings.language,
                        ) || fallback.language;
                    resolve(settings);
                });
            } catch (err) {
                fallback.settingsError = String(
                    (err && err.message) || err || t("popup.connect_failed"),
                );
                resolve(fallback);
            }
        });
    }

    function sendMessage(msg) {
        return new Promise((resolve) => {
            try {
                chrome.runtime.sendMessage(msg, (res) => {
                    resolve(chrome.runtime.lastError ? null : res);
                });
            } catch (_) {
                resolve(null);
            }
        });
    }

    // -------------------------------------------------------------------------
    // Minimal, safe Markdown renderer
    // -------------------------------------------------------------------------
    function escapeHtml(s) {
        return String(s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
    }

    function renderMarkdown(src) {
        if (!src) return "";
        const codeBlocks = [];
        src = src.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
            codeBlocks.push(
                `<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`,
            );
            return ` CB${codeBlocks.length - 1} `;
        });

        const inline = (t) => {
            t = escapeHtml(t);
            t = t.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
            t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
            t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
            t = t.replace(
                /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
                '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
            );
            return t;
        };

        const lines = src.split("\n");
        let html = "";
        let listType = null;
        const closeList = () => {
            if (listType) {
                html += `</${listType}>`;
                listType = null;
            }
        };

        for (const line of lines) {
            const cb = line.match(/^ CB(\d+) $/);
            if (cb) {
                closeList();
                html += codeBlocks[+cb[1]];
                continue;
            }
            if (/^\s*$/.test(line)) {
                closeList();
                continue;
            }
            let m;
            if ((m = line.match(/^###\s+(.*)/))) {
                closeList();
                html += `<h3>${inline(m[1])}</h3>`;
                continue;
            }
            if ((m = line.match(/^##\s+(.*)/))) {
                closeList();
                html += `<h2>${inline(m[1])}</h2>`;
                continue;
            }
            if ((m = line.match(/^#\s+(.*)/))) {
                closeList();
                html += `<h2>${inline(m[1])}</h2>`;
                continue;
            }
            if ((m = line.match(/^\s*[-*]\s+(.*)/))) {
                if (listType !== "ul") {
                    closeList();
                    html += "<ul>";
                    listType = "ul";
                }
                html += `<li>${inline(m[1])}</li>`;
                continue;
            }
            if ((m = line.match(/^\s*\d+\.\s+(.*)/))) {
                if (listType !== "ol") {
                    closeList();
                    html += "<ol>";
                    listType = "ol";
                }
                html += `<li>${inline(m[1])}</li>`;
                continue;
            }
            closeList();
            html += `<p>${inline(line)}</p>`;
        }
        closeList();
        return html;
    }

    // -------------------------------------------------------------------------
    // Styles (scoped to the shadow root)
    // -------------------------------------------------------------------------
    function CSS() {
        return `
:host { all: initial; }
* { box-sizing: border-box; }

.iwiki-btn {
  position: fixed;
  left: -9999px; top: -9999px;
  pointer-events: auto;
  margin: 0; padding: 2px;
  border: none; background: transparent;
  cursor: pointer; line-height: 0;
  border-radius: 10px;
  opacity: 0; transform: scale(.8);
  transition: opacity .12s ease, transform .12s ease;
  filter: drop-shadow(0 4px 10px rgba(39,51,56,.35));
}
.iwiki-btn.visible { opacity: 1; transform: scale(1); }
.iwiki-btn:hover { transform: scale(1.12); }
.iwiki-btn:active { transform: scale(1.02); }

.iwiki-popup {
  position: fixed;
  width: 360px;
  max-height: 460px;
  display: flex;
  flex-direction: column;
  pointer-events: auto;
  background: #ffffff;
  color: #273338;
  border-radius: 16px;
  border: 1px solid rgba(39,51,56,.10);
  box-shadow: 0 16px 48px rgba(39,51,56,.28);
  overflow: hidden;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
    "Helvetica Neue", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
  font-size: 14px;
  animation: iwiki-pop .14s ease-out;
}
/* Opacity-only so it never fights dragging or scroll anchoring. */
@keyframes iwiki-pop {
  from { opacity: 0; }
  to   { opacity: 1; }
}

.iwiki-head {
  display: flex; align-items: center; gap: 10px;
  padding: 12px 14px;
  background: linear-gradient(135deg, #2B5748 0%, #273338 100%);
  color: #fff;
  cursor: move;
  user-select: none;
  touch-action: none;
}
.iwiki-badge { line-height: 0; flex: 0 0 auto; }
.iwiki-titles { flex: 1 1 auto; min-width: 0; }
.iwiki-title {
  font-size: 11px; font-weight: 700; letter-spacing: .08em;
  text-transform: uppercase; color: #9CB080;
}
.iwiki-term {
  font-size: 14px; font-weight: 600; color: #fff;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  margin-top: 1px;
}
.iwiki-close {
  flex: 0 0 auto; border: none; background: transparent;
  color: rgba(255,255,255,.7); cursor: pointer;
  padding: 4px; border-radius: 8px; line-height: 0;
  transition: background .12s ease, color .12s ease;
}
.iwiki-close:hover { background: rgba(255,255,255,.14); color: #fff; }

.iwiki-body {
  padding: 14px 16px;
  overflow-y: auto;
  line-height: 1.62;
  color: #2b3a36;
}
.iwiki-body::-webkit-scrollbar { width: 9px; }
.iwiki-body::-webkit-scrollbar-thumb {
  background: #9CB080; border-radius: 8px;
  border: 2px solid #fff;
}

.iwiki-body p { margin: 0 0 9px; }
.iwiki-body h2 { font-size: 15px; margin: 12px 0 6px; color: #2B5748; }
.iwiki-body h3 { font-size: 14px; margin: 10px 0 5px; color: #2B5748; }
.iwiki-body ul, .iwiki-body ol { margin: 4px 0 10px; padding-left: 20px; }
.iwiki-body li { margin: 3px 0; }
.iwiki-body strong { color: #2B5748; font-weight: 700; }
.iwiki-body em { color: #618764; }
.iwiki-body a { color: #618764; text-decoration: underline; }
.iwiki-body code {
  background: #eef2ea; color: #2B5748;
  padding: 1px 5px; border-radius: 5px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 12.5px;
}
.iwiki-body pre {
  background: #273338; color: #e9efe6;
  padding: 10px 12px; border-radius: 10px;
  overflow-x: auto; margin: 8px 0;
}
.iwiki-body pre code { background: transparent; color: inherit; padding: 0; }
.iwiki-muted { color: #8a978f; }

.iwiki-cursor {
  display: inline-block; width: 7px; height: 15px;
  background: #618764; border-radius: 2px;
  margin-left: 2px; vertical-align: -2px;
  animation: iwiki-blink 1s step-end infinite;
}
@keyframes iwiki-blink { 50% { opacity: 0; } }

.iwiki-loading { display: flex; gap: 6px; padding: 6px 2px; }
.iwiki-loading span {
  width: 8px; height: 8px; border-radius: 50%;
  background: #9CB080; animation: iwiki-bounce 1.1s infinite ease-in-out both;
}
.iwiki-loading span:nth-child(1) { animation-delay: -.32s; }
.iwiki-loading span:nth-child(2) { animation-delay: -.16s; }
@keyframes iwiki-bounce {
  0%, 80%, 100% { transform: scale(.5); opacity: .4; }
  40% { transform: scale(1); opacity: 1; }
}

.iwiki-error {
  background: #fbecea; border: 1px solid #f0c9c2;
  color: #8a3122; border-radius: 10px; padding: 10px 12px;
  font-size: 13px;
}
.iwiki-error strong { display: block; margin-bottom: 3px; }
.iwiki-error div { word-break: break-word; }
.iwiki-open-settings {
  margin-top: 10px; border: none; cursor: pointer;
  background: #618764; color: #fff; font-weight: 600;
  padding: 8px 14px; border-radius: 9px; font-size: 13px;
}
.iwiki-open-settings:hover { background: #2B5748; }

.iwiki-foot {
  display: flex; align-items: center; justify-content: space-between;
  padding: 8px 14px;
  border-top: 1px solid rgba(39,51,56,.08);
  background: #f6f8f4;
}
.iwiki-model {
  font-size: 11px; color: #618764; font-weight: 600;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.iwiki-regen {
  display: inline-flex; align-items: center; gap: 5px;
  border: 1px solid #cdd9c8; background: #fff; color: #2B5748;
  font-size: 12px; font-weight: 600; cursor: pointer;
  padding: 5px 10px; border-radius: 8px; line-height: 1;
  transition: background .12s ease, border-color .12s ease;
}
.iwiki-popup.dragging { transition: none; }
.iwiki-regen:hover { background: #eef2ea; border-color: #9CB080; }
`;
    }
})();
