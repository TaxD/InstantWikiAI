// InstantWiki AI — standalone answer window.
// Opened by the background context-menu handler when the in-page popup is not
// available (Chrome's PDF viewer, chrome:// pages, ...). Streams the answer
// the same way the popup does; the body never auto-scrolls while streaming.
(async () => {
    await IWikiI18n.init();
    const t = (key, params) => IWikiI18n.t(key, params);
    const escapeHtml = IWikiMarkdown.escapeHtml;

    const params = new URLSearchParams(location.search);
    const text = (params.get("text") || "").slice(0, 2000);
    const context = {
        title: params.get("title") || "",
        url: params.get("url") || "",
        bodyText: "", // no page access here — the model can web-search instead
    };

    const body = document.getElementById("body");
    const regen = document.getElementById("regen");
    document.getElementById("term").textContent = text;
    document.getElementById("regen-label").textContent = t("popup.regenerate");
    if (text) document.title = `InstantWiki — ${text}`;

    chrome.storage.local.get("iwiki_settings", (d) => {
        const s = (d && d.iwiki_settings) || {};
        document.getElementById("model").textContent = s.model || "";
    });

    let currentPort = null;

    function run() {
        if (currentPort) {
            try {
                currentPort.disconnect();
            } catch (_) {}
            currentPort = null;
        }
        regen.hidden = true;
        body.innerHTML =
            '<div class="iwiki-loading"><span></span><span></span><span></span></div>';

        let port;
        try {
            port = chrome.runtime.connect({ name: "iwiki-stream" });
        } catch (_) {
            setError(t("popup.connect_failed"));
            return;
        }
        currentPort = port;
        let acc = "";

        port.onMessage.addListener((msg) => {
            if (!msg) return;
            if (msg.type === "delta") {
                acc += msg.delta;
                body.innerHTML =
                    IWikiMarkdown.render(acc) +
                    '<span class="iwiki-cursor"></span>';
            } else if (msg.type === "done") {
                body.innerHTML =
                    IWikiMarkdown.render(acc) ||
                    `<p class="iwiki-muted">${escapeHtml(t("popup.empty_response"))}</p>`;
                regen.hidden = false;
            } else if (msg.type === "error") {
                setError(msg.error);
            }
        });

        port.postMessage({ type: "explain", text, context });
    }

    function setError(message) {
        body.innerHTML = `<div class="iwiki-error"><strong>${escapeHtml(
            t("popup.error_title"),
        )}</strong><div>${escapeHtml(message || t("error.unknown"))}</div></div>`;
        regen.hidden = false;
    }

    regen.addEventListener("click", run);

    if (text) run();
})();
