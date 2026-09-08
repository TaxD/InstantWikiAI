// InstantWiki AI — options page logic

// Localized UI strings and language data from locales/ (see src/i18n.js).
const t = function (key, params) {
    return IWikiI18n.t(key, params);
};

const DEFAULTS = {
    authMode: "apiKey",
    apiKey: "",
    model: "gpt-5.6-terra",
    uiLanguage: "en", // resolved from the browser after IWikiI18n.init()
    language: "en",
    reasoningEffort: "low",
    fastMode: false,
    answerLevel: "basic",
};

// Reasoning effort for GPT-5/6 and o-series models. Mirror of background.js.
const REASONING_EFFORTS = [
    { labelKey: "reasoning.low", label: "Low", value: "low" },
    { labelKey: "reasoning.medium", label: "Medium", value: "medium" },
    { labelKey: "reasoning.high", label: "High", value: "high" },
    { labelKey: "reasoning.xhigh", label: "Very high", value: "xhigh" },
];

// Explanation depth and tone. Mirror of background.js.
const ANSWER_LEVELS = [
    { labelKey: "level.easy", label: "Easy to understand", value: "easy" },
    { labelKey: "level.basic", label: "Basic", value: "basic" },
    {
        labelKey: "level.professional",
        label: "Professional",
        value: "professional",
    },
];

const els = {
    uiLanguage: document.getElementById("uiLanguage"),
    authToggle: document.getElementById("authToggle"),
    apiKeySection: document.getElementById("apiKeySection"),
    chatgptSection: document.getElementById("chatgptSection"),
    oauthLogin: document.getElementById("oauthLogin"),
    oauthLogout: document.getElementById("oauthLogout"),
    oauthLoggedIn: document.getElementById("oauthLoggedIn"),
    oauthLoggedOut: document.getElementById("oauthLoggedOut"),
    accountEmail: document.getElementById("accountEmail"),
    oauthStatus: document.getElementById("oauthStatus"),
    apiKey: document.getElementById("apiKey"),
    toggleKey: document.getElementById("toggleKey"),
    model: document.getElementById("model"),
    reasoning: document.getElementById("reasoning"),
    fastMode: document.getElementById("fastMode"),
    language: document.getElementById("language"),
    languageSuggestions: document.getElementById("languageSuggestions"),
    answerLevel: document.getElementById("answerLevel"),
    save: document.getElementById("save"),
    savedMsg: document.getElementById("savedMsg"),
};

const segBtns = Array.from(els.authToggle.querySelectorAll(".seg-btn"));

let settings = Object.assign({}, DEFAULTS);
let authMode = DEFAULTS.authMode;
let availableModels = [DEFAULTS.model];

init();

async function init() {
    await IWikiI18n.init();
    DEFAULTS.uiLanguage = IWikiI18n.detectLanguageCode();
    DEFAULTS.language = IWikiI18n.detectIsoLanguageCode();
    settings = await getSettings();
    IWikiI18n.setLocale(settings.uiLanguage);
    applyI18n();

    availableModels = await loadModels();

    fillSelect(els.uiLanguage, IWikiI18n.getUiLanguageOptions());
    fillDatalist(
        els.languageSuggestions,
        IWikiI18n.getExplanationLanguageOptions(),
    );
    fillSelect(els.reasoning, REASONING_EFFORTS);
    fillSelect(els.answerLevel, ANSWER_LEVELS);

    authMode = settings.authMode ? settings.authMode : DEFAULTS.authMode;
    els.apiKey.value = settings.apiKey ? settings.apiKey : "";
    els.uiLanguage.value = settings.uiLanguage;
    els.language.value = settings.language;
    els.reasoning.value = settings.reasoningEffort;
    els.fastMode.checked = settings.fastMode === true;
    els.answerLevel.value = settings.answerLevel;

    await applyAuthMode(authMode);

    els.toggleKey.addEventListener("click", function () {
        const showing = els.apiKey.type === "text";
        els.apiKey.type = showing ? "password" : "text";
        updateToggleKeyLabel();
    });

    for (const b of segBtns) {
        b.addEventListener("click", async function () {
            if (b.dataset.mode === authMode) return;
            await applyAuthMode(b.dataset.mode);
            save();
        });
    }

    els.uiLanguage.addEventListener("change", onUiLanguageChange);
    els.oauthLogin.addEventListener("click", onOAuthLogin);
    els.oauthLogout.addEventListener("click", onOAuthLogout);

    els.save.addEventListener("click", save);
    els.apiKey.addEventListener("change", save);
    els.model.addEventListener("change", save);
    els.reasoning.addEventListener("change", save);
    els.fastMode.addEventListener("change", save);
    els.language.addEventListener("change", save);
    els.answerLevel.addEventListener("change", save);
}

function applyI18n() {
    if (!IWikiI18n.isLoaded()) return;
    document.documentElement.lang = IWikiI18n.getLocale();
    document.title = t("options.title");
    for (const el of document.querySelectorAll("[data-i18n]"))
        el.textContent = t(el.dataset.i18n);
    updateToggleKeyLabel();
}

function updateToggleKeyLabel() {
    const showing = els.apiKey.type === "text";
    els.toggleKey.textContent = showing ? t("options.hide") : t("options.show");
}

function fillSelect(selectEl, items) {
    selectEl.innerHTML = "";
    for (const item of items) {
        const opt = document.createElement("option");
        opt.value = item.value;
        opt.textContent =
            item.labelKey && IWikiI18n.isLoaded()
                ? t(item.labelKey)
                : item.label;
        selectEl.appendChild(opt);
    }
}

function fillDatalist(datalistEl, items) {
    datalistEl.innerHTML = "";
    for (const item of items) {
        const opt = document.createElement("option");
        opt.value = item.value;
        opt.label = item.label;
        opt.textContent = item.label;
        datalistEl.appendChild(opt);
    }
}

function refillLocalizedSelects() {
    const uiLanguage = els.uiLanguage.value
        ? els.uiLanguage.value
        : settings.uiLanguage;
    const language = els.language.value
        ? els.language.value
        : settings.language;
    const reasoning = els.reasoning.value
        ? els.reasoning.value
        : settings.reasoningEffort;
    const answerLevel = els.answerLevel.value
        ? els.answerLevel.value
        : settings.answerLevel;

    fillSelect(els.uiLanguage, IWikiI18n.getUiLanguageOptions());
    fillDatalist(
        els.languageSuggestions,
        IWikiI18n.getExplanationLanguageOptions(),
    );
    fillSelect(els.reasoning, REASONING_EFFORTS);
    fillSelect(els.answerLevel, ANSWER_LEVELS);

    els.uiLanguage.value = uiLanguage;
    els.language.value = language;
    els.reasoning.value = reasoning;
    els.answerLevel.value = answerLevel;
}

async function onUiLanguageChange() {
    settings.uiLanguage = normalizeUiLanguageValue(
        els.uiLanguage.value,
        DEFAULTS.uiLanguage,
    );
    IWikiI18n.setLocale(settings.uiLanguage);
    applyI18n();
    refillLocalizedSelects();
    await applyAuthMode(authMode);
    save();
}

function normalizeUiLanguageValue(value, fallback) {
    const normalized = IWikiI18n.normalizeLanguageCode(value);
    return normalized ? normalized : fallback;
}

function normalizeExplanationLanguageValue(value, fallback) {
    const normalized = IWikiI18n.normalizeIsoLanguageCode(value);
    return normalized ? normalized : fallback;
}

function normalizeSettings(raw) {
    const next = Object.assign({}, DEFAULTS, raw);
    next.uiLanguage = normalizeUiLanguageValue(
        next.uiLanguage,
        DEFAULTS.uiLanguage,
    );
    next.language = normalizeExplanationLanguageValue(
        next.language,
        DEFAULTS.language,
    );
    return next;
}

function getSettings() {
    return new Promise(function (resolve) {
        chrome.storage.local.get("iwiki_settings", function (d) {
            const raw = d ? d.iwiki_settings : null;
            resolve(normalizeSettings(raw ? raw : {}));
        });
    });
}

async function applyAuthMode(mode) {
    authMode = mode;
    for (const b of segBtns)
        b.classList.toggle("active", b.dataset.mode === mode);
    els.apiKeySection.hidden = mode !== "apiKey";
    els.chatgptSection.hidden = mode !== "chatgpt";

    if (mode === "chatgpt") {
        // Only the fixed model list is reachable through the ChatGPT backend.
        if (!availableModels.includes(settings.model))
            settings.model = availableModels[0];
        await refreshOAuthStatus();
    }

    populateModels(availableModels, settings.model);
}

async function refreshOAuthStatus() {
    const res = await sendMessage({ type: "oauthStatus" });
    let status = { loggedIn: false };
    if (res) {
        if (res.status) status = res.status;
    }
    if (status.loggedIn) {
        els.oauthLoggedIn.hidden = false;
        els.oauthLoggedOut.hidden = true;
        els.accountEmail.textContent = status.email
            ? status.email
            : status.accountId
              ? status.accountId
              : t("oauth.logged_in");
        setOAuthStatus(
            status.plan
                ? t("oauth.logged_in_plan", { plan: status.plan })
                : t("oauth.login_success"),
            "ok",
        );
    } else {
        els.oauthLoggedIn.hidden = true;
        els.oauthLoggedOut.hidden = false;
        setOAuthStatus(t("options.oauth_hint"), "");
    }
}

async function onOAuthLogin() {
    els.oauthLogin.disabled = true;
    setOAuthStatus(t("oauth.waiting"), "");
    const res = await sendMessage({ type: "oauthLogin" });
    els.oauthLogin.disabled = false;
    if (res) {
        if (res.ok) {
            await refreshOAuthStatus();
            save();
            return;
        }
    }
    const error = res && res.error ? res.error : t("oauth.login_failed");
    setOAuthStatus(error, "error");
}

async function onOAuthLogout() {
    await sendMessage({ type: "oauthLogout" });
    await refreshOAuthStatus();
}

// The supported model list is static and owned by background.js.
async function loadModels() {
    const res = await sendMessage({ type: "getModels" });
    return res && res.models && res.models.length
        ? res.models
        : [DEFAULTS.model];
}

function populateModels(models, selected) {
    const list = models.slice();
    // Keep a previously saved model (e.g. from an older version) selectable
    // in API-key mode; the ChatGPT mode clamps to the list in applyAuthMode.
    if (selected) {
        if (!list.includes(selected)) list.unshift(selected);
    }

    els.model.innerHTML = "";
    for (const id of list) {
        const opt = document.createElement("option");
        opt.value = id;
        opt.textContent = id;
        els.model.appendChild(opt);
    }

    let value = list[0] ? list[0] : DEFAULTS.model;
    if (selected) {
        if (list.includes(selected)) value = selected;
    }
    els.model.value = value;
}

function save() {
    settings = {
        authMode,
        apiKey: els.apiKey.value.trim(),
        model: els.model.value ? els.model.value : DEFAULTS.model,
        fastMode: els.fastMode.checked,
        uiLanguage: normalizeUiLanguageValue(
            els.uiLanguage.value,
            DEFAULTS.uiLanguage,
        ),
        language: normalizeExplanationLanguageValue(
            els.language.value,
            DEFAULTS.language,
        ),
        reasoningEffort: els.reasoning.value
            ? els.reasoning.value
            : DEFAULTS.reasoningEffort,
        answerLevel: els.answerLevel.value
            ? els.answerLevel.value
            : DEFAULTS.answerLevel,
    };
    chrome.storage.local.set({ iwiki_settings: settings }, function () {
        els.savedMsg.hidden = false;
        clearTimeout(save._t);
        save._t = setTimeout(function () {
            els.savedMsg.hidden = true;
        }, 1600);
    });
}

function setOAuthStatus(text, kind) {
    const el = els.oauthStatus;
    el.textContent = text;
    el.classList.remove(
        "modelStatus-error",
        "modelStatus-ok",
        "modelStatus-warn",
    );
    if (kind === "error") el.classList.add("modelStatus-error");
    else if (kind === "ok") el.classList.add("modelStatus-ok");
    else if (kind === "warn") el.classList.add("modelStatus-warn");
}

function sendMessage(msg) {
    return new Promise(function (resolve) {
        chrome.runtime.sendMessage(msg, function (res) {
            if (chrome.runtime.lastError) {
                resolve({
                    ok: false,
                    error: chrome.runtime.lastError.message,
                    models: [],
                });
            } else {
                resolve(res);
            }
        });
    });
}
