// InstantWiki AI — background service worker
// - Streams GPT explanations (OpenAI Responses API) to the content script.
// - Supports two auth modes: an OpenAI API key, or "Sign in with ChatGPT"
//   (the Codex CLI OAuth flow) which routes requests through the ChatGPT
//   backend so answers draw on the user's ChatGPT subscription.

importScripts("i18n.js");
IWikiI18n.init();
const t = (key, params) => IWikiI18n.t(key, params);

const OPENAI_BASE = "https://api.openai.com/v1";

// --- "Sign in with ChatGPT" (Codex OAuth) -----------------------------------
// These are the public Codex CLI OAuth client details. This is an UNOFFICIAL
// path (not a sanctioned third-party API); OpenAI may change or block it at any
// time. See README for caveats.
const OAUTH_ISSUER = "https://auth.openai.com";
const OAUTH_CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
const OAUTH_REDIRECT_PORT = 1455; // Codex default; 1457 is the documented fallback
const CHATGPT_BASE = "https://chatgpt.com/backend-api/codex";

// Supported models (static; the options page reads this via "getModels").
// Both auth modes use the same curated list.
const MODELS = ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-6-astra"];

const SETTINGS_DEFAULTS = {
    authMode: "apiKey", // "apiKey" | "chatgpt"
    apiKey: "",
    model: MODELS[1],
    reasoningEffort: "low", // "low" | "medium" | "high" | "xhigh"
    fastMode: false,
    answerLevel: "basic", // "easy" | "basic" | "professional"
};

// Valid reasoning-effort values; anything else falls back to the default.
const REASONING_EFFORTS = ["low", "medium", "high", "xhigh"];

async function getSettings() {
    // Language defaults come from languages.csv, so wait for the CSVs.
    await IWikiI18n.init();
    const defaults = Object.assign({}, SETTINGS_DEFAULTS, {
        uiLanguage: IWikiI18n.detectLanguageCode(),
        language: IWikiI18n.detectIsoLanguageCode(),
    });
    const { iwiki_settings } = await chrome.storage.local.get("iwiki_settings");
    const settings = Object.assign({}, defaults, iwiki_settings || {});
    settings.uiLanguage =
        IWikiI18n.normalizeLanguageCode(settings.uiLanguage) ||
        defaults.uiLanguage;
    settings.language =
        IWikiI18n.normalizeIsoLanguageCode(settings.language) ||
        defaults.language;
    IWikiI18n.setLocale(settings.uiLanguage);
    return settings;
}

// ---------------------------------------------------------------------------
// Toolbar icon -> open the settings side panel.
// `openPanelOnActionClick` makes a toolbar-icon click open the side panel
// automatically (chrome.action.onClicked then does NOT fire). On older
// browsers without the Side Panel API we fall back to the options tab.
// ---------------------------------------------------------------------------
function enableSidePanel() {
    if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
        chrome.sidePanel
            .setPanelBehavior({ openPanelOnActionClick: true })
            .catch(() => {});
    }
}
enableSidePanel();
chrome.runtime.onInstalled.addListener(() => {
    enableSidePanel();
    // Drop the model-list cache left behind by versions that fetched models
    // from the OpenAI API.
    chrome.storage.local.remove("iwiki_models").catch(() => {});
});

chrome.action.onClicked.addListener(() => {
    // Fallback only — fires when the side panel could not be enabled.
    chrome.runtime.openOptionsPage();
});

// ---------------------------------------------------------------------------
// Context menu — "Explain with InstantWiki" on any text selection. This is the
// entry point for pages where the content script cannot run (e.g. Chrome's
// built-in PDF viewer): the answer then streams into a small extension window.
// ---------------------------------------------------------------------------
const CONTEXT_MENU_ID = "iwiki-explain";
// Recreated on every service-worker start so the title follows the UI locale.
IWikiI18n.init().then(() => {
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: CONTEXT_MENU_ID,
            title: t("context_menu.explain"),
            contexts: ["selection"],
        });
    });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== CONTEXT_MENU_ID || !info.selectionText) return;
    const text = info.selectionText.trim().slice(0, 2000);
    if (!text) return;

    const openAnswerWindow = () => {
        const params = new URLSearchParams({
            text,
            title: (tab && tab.title) || "",
            url: info.pageUrl || (tab && tab.url) || "",
        });
        chrome.windows.create({
            url: chrome.runtime.getURL("src/answer.html") + "?" + params,
            type: "popup",
            width: 420,
            height: 560,
        });
    };

    if (!tab || tab.id == null) {
        openAnswerWindow();
        return;
    }
    // Prefer the in-page popup; fall back to the window when no content script
    // is listening (PDF viewer, chrome:// pages, etc.).
    chrome.tabs.sendMessage(tab.id, { type: "iwikiExplain", text }, (res) => {
        if (chrome.runtime.lastError || !res || !res.ok) openAnswerWindow();
    });
});

async function openSettings(sender) {
    const tab = sender && sender.tab;
    if (chrome.sidePanel && chrome.sidePanel.open && tab) {
        try {
            await chrome.sidePanel.open(
                tab.id != null ? { tabId: tab.id } : { windowId: tab.windowId },
            );
            return { ok: true };
        } catch (_) {
            /* user gesture lost / unsupported — fall back below */
        }
    }
    chrome.runtime.openOptionsPage();
    return { ok: true };
}

// ---------------------------------------------------------------------------
// Simple (non-streaming) messages
// ---------------------------------------------------------------------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.type === "getModels") {
        sendResponse({ ok: true, models: MODELS.slice() });
        return; // synchronous response
    }
    if (msg && msg.type === "openOptions") {
        openSettings(sender).then(sendResponse);
        return true; // async
    }
    if (msg && msg.type === "oauthLogin") {
        startOAuthLogin()
            .then((status) => sendResponse({ ok: true, status }))
            .catch((err) =>
                sendResponse({
                    ok: false,
                    error: String((err && err.message) || err),
                }),
            );
        return true; // async
    }
    if (msg && msg.type === "oauthLogout") {
        chrome.storage.local
            .remove("iwiki_oauth")
            .then(() => sendResponse({ ok: true }));
        return true; // async
    }
    if (msg && msg.type === "oauthStatus") {
        getOAuthStatus().then((status) => sendResponse({ ok: true, status }));
        return true; // async
    }
});

// ---------------------------------------------------------------------------
// Streaming explanations (long-lived port)
// ---------------------------------------------------------------------------
chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "iwiki-stream") return;

    const controller = new AbortController();
    port.onDisconnect.addListener(() => controller.abort());

    port.onMessage.addListener((msg) => {
        if (msg && msg.type === "explain") {
            streamExplain(port, msg, controller.signal);
        }
    });
});

async function streamExplain(port, { text, context }, signal) {
    await IWikiI18n.init(); // error strings below come from the CSV
    // Secrets (API key / OAuth tokens) are read here in the background, never
    // passed in from the content script (which runs in the page context).
    const settings = await getSettings();
    const authMode = settings.authMode || "apiKey";
    const language = settings.language; // normalized by getSettings()
    const answerLevel = settings.answerLevel || SETTINGS_DEFAULTS.answerLevel;
    const reasoningEffort = REASONING_EFFORTS.includes(settings.reasoningEffort)
        ? settings.reasoningEffort
        : SETTINGS_DEFAULTS.reasoningEffort;
    let model = settings.model || SETTINGS_DEFAULTS.model;

    const instructions = buildInstructions(language, answerLevel);
    const inputText = buildInput(text, context);

    // Resolve the endpoint + auth headers for the chosen mode.
    let url, headers;
    if (authMode === "chatgpt") {
        if (!MODELS.includes(model)) model = MODELS[0];
        let token;
        try {
            token = await getValidAccessToken();
        } catch (err) {
            safePost(port, {
                type: "error",
                error: String((err && err.message) || err),
            });
            return;
        }
        url = `${CHATGPT_BASE}/responses`;
        headers = {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
            Authorization: `Bearer ${token.accessToken}`,
            "chatgpt-account-id": token.accountId,
            "OpenAI-Beta": "responses=experimental",
            originator: "codex_cli_rs",
            session_id: crypto.randomUUID(),
        };
    } else {
        if (!settings.apiKey) {
            safePost(port, {
                type: "error",
                error: t("error.no_api_key"),
            });
            return;
        }
        url = `${OPENAI_BASE}/responses`;
        headers = {
            "Content-Type": "application/json",
            Authorization: `Bearer ${settings.apiKey}`,
        };
    }

    // The ChatGPT (Codex) backend requires `input` to be a list of message
    // items; the API-key Responses endpoint accepts a plain string.
    const input =
        authMode === "chatgpt"
            ? [
                  {
                      type: "message",
                      role: "user",
                      content: [{ type: "input_text", text: inputText }],
                  },
              ]
            : inputText;

    // Let the model search the web when the page context is not enough.
    const body = {
        model,
        service_tier: settings.fastMode === true ? "priority" : "default",
        instructions,
        input,
        stream: true,
        tools: [{ type: "web_search" }],
    };
    // GPT-5/6 / o-series are reasoning models: they take `reasoning.effort`
    // instead of `temperature`. ("-chat" variants are not reasoning models.)
    const isReasoning = /^(gpt-[56]|o\d)/i.test(model) && !/chat/i.test(model);
    if (isReasoning) {
        body.reasoning = { effort: reasoningEffort };
    } else if (authMode !== "chatgpt") {
        body.temperature = 0.3;
    }
    // The ChatGPT backend only serves un-stored (ephemeral) responses.
    if (authMode === "chatgpt") body.store = false;

    try {
        const resp = await fetch(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal,
        });

        if (!resp.ok || !resp.body) {
            const detail = await safeErrorText(resp);
            safePost(port, {
                type: "error",
                error: t("error.request_failed", {
                    status: resp.status,
                    detail,
                }).trim(),
            });
            return;
        }

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const lines = buffer.split("\n");
            buffer = lines.pop(); // keep the (possibly partial) last line

            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed || !trimmed.startsWith("data:")) continue;
                const data = trimmed.slice(5).trim();
                if (data === "[DONE]") {
                    safePost(port, { type: "done" });
                    return;
                }
                try {
                    const evt = JSON.parse(data);
                    // Forward streamed answer text.
                    if (
                        evt.type === "response.output_text.delta" ||
                        evt.type === "response.refusal.delta"
                    ) {
                        if (evt.delta)
                            safePost(port, { type: "delta", delta: evt.delta });
                    } else if (
                        evt.type === "response.completed" ||
                        evt.type === "response.incomplete"
                    ) {
                        safePost(port, { type: "done" });
                        return;
                    } else if (
                        evt.type === "response.failed" ||
                        evt.type === "error" ||
                        evt.type === "response.error"
                    ) {
                        safePost(port, {
                            type: "error",
                            error: extractEventError(evt),
                        });
                        return;
                    }
                } catch (_) {
                    /* ignore keep-alive / non-JSON lines */
                }
            }
        }
        safePost(port, { type: "done" });
    } catch (err) {
        if (signal.aborted) return; // popup closed — silently stop
        safePost(port, {
            type: "error",
            error: String((err && err.message) || err),
        });
    }
}

function extractEventError(evt) {
    return (
        (evt.response && evt.response.error && evt.response.error.message) ||
        (evt.error && evt.error.message) ||
        evt.message ||
        t("error.unknown")
    );
}

// Per-level guidance appended to the base instructions. "basic" keeps the
// default balanced tone, so it adds nothing.
const ANSWER_LEVEL_GUIDANCE = {
    easy:
        "- Aim this explanation at a beginner with no background. Use plain, everyday language and concrete analogies. " +
        "Avoid jargon; if a technical term is unavoidable, define it in simple words right away.\n",
    basic: "",
    professional:
        "- Aim this explanation at a knowledgeable professional. Use precise, domain-specific terminology and assume familiarity with fundamentals. " +
        "Be rigorous and include relevant nuances, edge cases, or technical depth.\n",
};

function buildInstructions(language, answerLevel) {
    const levelGuidance =
        ANSWER_LEVEL_GUIDANCE[answerLevel] || ANSWER_LEVEL_GUIDANCE.basic;
    return (
        "You are InstantWiki, an expert assistant embedded in the user's web browser. " +
        "The user selects a term or phrase on a web page and you explain its concept clearly and concisely, " +
        "using the page as context.\n" +
        "Guidelines:\n" +
        "- Explain what the selected term means, focusing on the underlying concept.\n" +
        "- Use the surrounding page context to disambiguate and tailor the explanation to how the term is used on this page.\n" +
        "- Be accurate and concise. Prefer short paragraphs and use Markdown (bold, lists, small headings) when it helps.\n" +
        "- Start directly with the explanation; do not restate the question or add greetings.\n" +
        "- Use the web search tool when the page context is insufficient or the topic needs up-to-date facts.\n" +
        levelGuidance +
        `- Always respond in the language identified by ISO 639-1 code "${language}".`
    );
}

function buildInput(text, context) {
    const ctx = context || {};
    return (
        `# Page\n` +
        `Title: ${ctx.title || "(unknown)"}\n` +
        `URL: ${ctx.url || ""}\n` +
        (ctx.metaDesc ? `Description: ${ctx.metaDesc}\n` : "") +
        `\n# Page context (excerpt)\n"""\n${ctx.bodyText || ""}\n"""\n` +
        `\n# Selected text to explain\n"${text}"`
    );
}

function safePost(port, message) {
    try {
        port.postMessage(message);
    } catch (_) {
        /* port already disconnected */
    }
}

async function safeErrorText(resp) {
    try {
        const t = await resp.text();
        try {
            const j = JSON.parse(t);
            return j.error && j.error.message ? j.error.message : t;
        } catch (_) {
            return t.slice(0, 300);
        }
    } catch (_) {
        return "";
    }
}

// ---------------------------------------------------------------------------
// "Sign in with ChatGPT" — Codex OAuth (Authorization Code + PKCE)
// ---------------------------------------------------------------------------

// Open the ChatGPT login page, capture the localhost redirect via
// webNavigation (no local server needed), then exchange the code for tokens.
function startOAuthLogin() {
    return new Promise(async (resolve, reject) => {
        let verifier, challenge, state;
        try {
            await IWikiI18n.init(); // error strings below come from the CSV
            verifier = randomString(64);
            challenge = await sha256Base64url(verifier);
            state = randomString(32);
        } catch (err) {
            reject(err);
            return;
        }

        const redirectUri = `http://localhost:${OAUTH_REDIRECT_PORT}/auth/callback`;
        const authUrl = buildAuthorizeUrl({ challenge, state, redirectUri });

        let settled = false;
        const cleanup = () => {
            clearTimeout(timer);
            try {
                chrome.webNavigation.onBeforeNavigate.removeListener(onNav);
            } catch (_) {}
        };
        const fail = (err) => {
            if (!settled) {
                settled = true;
                cleanup();
                reject(err);
            }
        };
        const succeed = (val) => {
            if (!settled) {
                settled = true;
                cleanup();
                resolve(val);
            }
        };

        const timer = setTimeout(
            () => fail(new Error(t("error.oauth_timeout"))),
            5 * 60 * 1000,
        );

        const onNav = async (details) => {
            if (details.frameId !== 0) return; // top frame only
            let captured;
            try {
                captured = new URL(details.url);
            } catch (_) {
                return;
            }
            const code = captured.searchParams.get("code");
            const err = captured.searchParams.get("error");
            const gotState = captured.searchParams.get("state");
            if (!code && !err) return; // not the callback we care about

            // Close the (failed) localhost tab — nothing is listening there.
            if (details.tabId != null) {
                try {
                    await chrome.tabs.remove(details.tabId);
                } catch (_) {}
            }

            try {
                if (err)
                    throw new Error(t("error.oauth_denied", { error: err }));
                if (gotState !== state)
                    throw new Error(t("error.oauth_state_mismatch"));
                const tokens = await exchangeCode(code, verifier, redirectUri);
                await saveTokens(tokens);
                succeed(await getOAuthStatus());
            } catch (e) {
                fail(e);
            }
        };

        chrome.webNavigation.onBeforeNavigate.addListener(onNav, {
            url: [
                { urlPrefix: "http://localhost:1455/auth/callback" },
                { urlPrefix: "http://localhost:1457/auth/callback" },
            ],
        });

        try {
            await chrome.tabs.create({ url: authUrl });
        } catch (e) {
            fail(e);
        }
    });
}

function buildAuthorizeUrl({ challenge, state, redirectUri }) {
    const params = new URLSearchParams({
        response_type: "code",
        client_id: OAUTH_CLIENT_ID,
        redirect_uri: redirectUri,
        scope: "openid profile email offline_access",
        code_challenge: challenge,
        code_challenge_method: "S256",
        id_token_add_organizations: "true",
        codex_cli_simplified_flow: "true",
        state,
        originator: "codex_cli_rs",
    });
    return `${OAUTH_ISSUER}/oauth/authorize?${params.toString()}`;
}

async function exchangeCode(code, verifier, redirectUri) {
    const body = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: OAUTH_CLIENT_ID,
        code_verifier: verifier,
    });
    const resp = await fetch(`${OAUTH_ISSUER}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
    });
    if (!resp.ok) {
        throw new Error(
            t("error.token_exchange_failed", {
                status: resp.status,
                detail: await safeErrorText(resp),
            }).trim(),
        );
    }
    return resp.json();
}

async function refreshTokens(refreshToken) {
    const body = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: OAUTH_CLIENT_ID,
        scope: "openid profile email",
    });
    const resp = await fetch(`${OAUTH_ISSUER}/oauth/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
    });
    if (!resp.ok) {
        throw new Error(
            t("error.session_refresh_failed", {
                status: resp.status,
                detail: await safeErrorText(resp),
            }).trim(),
        );
    }
    return resp.json();
}

// Persist a token response, carrying over fields a refresh may omit.
async function saveTokens(tok, prev) {
    prev = prev || {};
    const idToken = tok.id_token || prev.idToken || "";
    const claims = parseJwtClaims(idToken) || {};
    const authClaims = claims["https://api.openai.com/auth"] || {};
    const expiresIn = Number(tok.expires_in) || 3600;
    const data = {
        accessToken: tok.access_token || prev.accessToken || "",
        refreshToken: tok.refresh_token || prev.refreshToken || "",
        idToken,
        accountId: authClaims.chatgpt_account_id || prev.accountId || "",
        email: claims.email || prev.email || "",
        plan: authClaims.chatgpt_plan_type || prev.plan || "",
        exp: Date.now() + expiresIn * 1000,
    };
    await chrome.storage.local.set({ iwiki_oauth: data });
    return data;
}

// Return a non-expired access token + account id, refreshing if needed.
async function getValidAccessToken() {
    const { iwiki_oauth } = await chrome.storage.local.get("iwiki_oauth");
    if (!iwiki_oauth || !iwiki_oauth.accessToken) {
        throw new Error(t("error.chatgpt_login_required"));
    }
    let data = iwiki_oauth;
    if (data.exp && Date.now() > data.exp - 5 * 60 * 1000) {
        if (!data.refreshToken) throw new Error(t("error.session_expired"));
        const tok = await refreshTokens(data.refreshToken);
        data = await saveTokens(tok, data);
    }
    return { accessToken: data.accessToken, accountId: data.accountId };
}

async function getOAuthStatus() {
    const { iwiki_oauth } = await chrome.storage.local.get("iwiki_oauth");
    if (!iwiki_oauth || !iwiki_oauth.accessToken) return { loggedIn: false };
    return {
        loggedIn: true,
        email: iwiki_oauth.email || "",
        accountId: iwiki_oauth.accountId || "",
        plan: iwiki_oauth.plan || "",
        exp: iwiki_oauth.exp || 0,
    };
}

// --- small crypto / encoding helpers ---------------------------------------
function base64urlFromBytes(bytes) {
    let str = "";
    for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
    return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomString(nBytes) {
    const arr = new Uint8Array(nBytes);
    crypto.getRandomValues(arr);
    return base64urlFromBytes(arr);
}

async function sha256Base64url(input) {
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(input),
    );
    return base64urlFromBytes(new Uint8Array(digest));
}

function parseJwtClaims(jwt) {
    try {
        const b64 = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
        const json = decodeURIComponent(
            atob(b64 + pad)
                .split("")
                .map((c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0"))
                .join(""),
        );
        return JSON.parse(json);
    } catch (_) {
        return null;
    }
}
