// InstantWiki AI — CSV-based localization
// Loaded as a plain script in all three contexts: service worker via
// importScripts, content script, options page. Exposes one global: IWikiI18n.
//
// All localization data lives in the locales/ folder:
//   - locales/strings.csv   — UI strings, one column per UI locale
//   - locales/languages.csv — ISO 639-1 codes, English labels, native UI
//     labels (only for UI locales), and extra name aliases
// The set of UI locales is the strings.csv header; languages.csv supplies
// labels and the full ISO code list. The selected locale is read from
// settings.uiLanguage, defaulting to the browser UI language.
(function () {
    const STRINGS_CSV_PATH = "locales/strings.csv";
    const LANGUAGES_CSV_PATH = "locales/languages.csv";
    const FALLBACK_LOCALE = "en";

    let table = {}; // strings.csv: key -> { locale -> text }
    let locales = []; // UI locales (strings.csv header)
    let languages = []; // languages.csv rows: { code, label, uiLabel }
    let isoCodes = []; // ISO 639-1 codes (languages.csv "code" column)
    let nameToCode = {}; // lowercased label/alias -> code
    let locale = FALLBACK_LOCALE;
    let readyPromise = null;

    function browserLanguage() {
        try {
            const lang = chrome.i18n.getUILanguage();
            return lang ? lang : FALLBACK_LOCALE;
        } catch (_) {
            const nav = globalThis.navigator;
            if (nav) {
                if (nav.language) return nav.language;
                if (nav.languages) {
                    if (nav.languages[0]) return nav.languages[0];
                }
            }
            return FALLBACK_LOCALE;
        }
    }

    function primarySubtag(value) {
        const raw = String(value ? value : "").trim();
        if (!raw) return "";
        return raw.toLowerCase().replace(/_/g, "-").split("-")[0];
    }

    function looksLikeIsoCode(code) {
        return /^[a-z]{2}$/.test(code);
    }

    // Validate against the loaded UI locales. Before the CSVs load, fall back
    // to accepting any two-letter code; resolveLocale() still guards actual
    // locale selection against the loaded locale list.
    function normalizeLanguageCode(value) {
        const primary = primarySubtag(value);
        if (!primary) return "";
        if (!locales.length) return looksLikeIsoCode(primary) ? primary : "";
        if (locales.includes(primary)) return primary;
        const mapped = nameToCode[String(value).trim().toLowerCase()];
        return mapped && locales.includes(mapped) ? mapped : "";
    }

    function normalizeIsoLanguageCode(value) {
        const primary = primarySubtag(value);
        if (!primary) return "";
        if (!isoCodes.length) return looksLikeIsoCode(primary) ? primary : "";
        if (isoCodes.includes(primary)) return primary;
        const mapped = nameToCode[String(value).trim().toLowerCase()];
        return mapped ? mapped : "";
    }

    function detectLanguageCode() {
        const code = normalizeLanguageCode(browserLanguage());
        return code ? code : FALLBACK_LOCALE;
    }

    function detectIsoLanguageCode() {
        const code = normalizeIsoLanguageCode(browserLanguage());
        return code ? code : FALLBACK_LOCALE;
    }

    function resolveLocale(value) {
        const normalized = normalizeLanguageCode(value);
        const code = normalized ? normalized : detectLanguageCode();
        return locales.includes(code) ? code : FALLBACK_LOCALE;
    }

    function getStoredUiLanguage() {
        return new Promise(function (resolve) {
            try {
                if (!chrome.storage) {
                    resolve("");
                    return;
                }
                if (!chrome.storage.local) {
                    resolve("");
                    return;
                }
                chrome.storage.local.get("iwiki_settings", function (d) {
                    let settings = {};
                    if (d) {
                        if (d.iwiki_settings) settings = d.iwiki_settings;
                    }
                    resolve(settings.uiLanguage ? settings.uiLanguage : "");
                });
            } catch (_) {
                resolve("");
            }
        });
    }

    // Minimal CSV parser: quoted fields, double quote escapes, CR/LF line ends.
    // Quoted fields may contain commas and newlines.
    function parseCsv(text) {
        const rows = [];
        let row = [];
        let field = "";
        let inQuotes = false;
        let i = 0;
        while (i !== text.length) {
            const ch = text[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (text[i + 1] === '"') {
                        field += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    field += ch;
                }
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === ",") {
                row.push(field);
                field = "";
            } else if (ch === "\n") {
                row.push(field);
                field = "";
                let keepRow = row.length !== 1;
                if (!keepRow) keepRow = row[0] !== "";
                if (keepRow) rows.push(row);
                row = [];
            } else if (ch !== "\r") {
                field += ch;
            }
            i++;
        }
        if (field !== "") {
            row.push(field);
            rows.push(row);
        } else if (row.length) {
            row.push(field);
            rows.push(row);
        }
        return rows;
    }

    function loadStringsFromText(text) {
        const rows = parseCsv(text);
        const shifted = rows.shift();
        const header = shifted ? shifted : [];
        locales = header.slice(1).filter(Boolean);
        if (!locales.includes(FALLBACK_LOCALE))
            locales.unshift(FALLBACK_LOCALE);

        table = {};
        for (const row of rows) {
            if (!row[0]) continue;
            const entry = {};
            let i = 1;
            while (i !== header.length) {
                entry[header[i]] = row[i] ? row[i] : "";
                i++;
            }
            table[row[0]] = entry;
        }
        locale = resolveLocale(locale);
    }

    // languages.csv columns: code,label,uiLabel,aliases (aliases are
    // pipe-separated extra names mapping to the code, e.g. for zh).
    function loadLanguagesFromText(text) {
        const rows = parseCsv(text);
        rows.shift(); // header
        languages = [];
        isoCodes = [];
        nameToCode = {};
        for (const row of rows) {
            const code = row[0] ? row[0].trim().toLowerCase() : "";
            if (!looksLikeIsoCode(code)) continue;
            const label = row[1] ? row[1] : "";
            const uiLabel = row[2] ? row[2] : "";
            languages.push({ code, label, uiLabel });
            isoCodes.push(code);
            if (label) nameToCode[label.toLowerCase()] = code;
            const aliases = row[3] ? row[3].split("|") : [];
            for (const alias of aliases) {
                const key = alias.trim().toLowerCase();
                if (key) nameToCode[key] = code;
            }
        }
    }

    function loadCsv(path, apply) {
        return Promise.resolve()
            .then(function () {
                return fetch(chrome.runtime.getURL(path));
            })
            .then(function (resp) {
                return resp.text();
            })
            .then(apply)
            .catch(function () {});
    }

    // Idempotent and safe to call from every entry point that needs t().
    // Never rejects: with a missing CSV, t() falls back to the key and the
    // options page keeps its English HTML.
    function init() {
        if (!readyPromise) {
            readyPromise = Promise.all([
                loadCsv(STRINGS_CSV_PATH, loadStringsFromText),
                loadCsv(LANGUAGES_CSV_PATH, loadLanguagesFromText),
            ])
                .then(getStoredUiLanguage)
                .then(function (stored) {
                    setLocale(stored ? stored : detectLanguageCode());
                })
                .catch(function () {});
        }
        return readyPromise;
    }

    function t(key, params) {
        const entry = table[key];
        let s = "";
        if (entry) s = entry[locale] ? entry[locale] : entry.en;
        if (!s) s = key;
        if (params) {
            s = s.replace(/\{(\w+)\}/g, function (m, name) {
                return Object.prototype.hasOwnProperty.call(params, name)
                    ? String(params[name])
                    : m;
            });
        }
        return s;
    }

    function setLocale(nextLocale) {
        locale = resolveLocale(nextLocale);
        return locale;
    }

    function getLocale() {
        return locale;
    }

    function getLocales() {
        return locales.slice();
    }

    // UI-language <select> options: every strings.csv locale, labeled with the
    // native uiLabel from languages.csv (falling back to the English label).
    function getUiLanguageOptions() {
        const options = [];
        const seen = new Set();
        for (const lang of languages) {
            if (!locales.includes(lang.code)) continue;
            options.push({
                value: lang.code,
                label: lang.uiLabel
                    ? lang.uiLabel
                    : lang.label
                      ? lang.label
                      : lang.code,
            });
            seen.add(lang.code);
        }
        for (const code of locales) {
            if (!seen.has(code)) options.push({ value: code, label: code });
        }
        return options;
    }

    // Explanation-language suggestions: every ISO 639-1 code in languages.csv.
    function getExplanationLanguageOptions() {
        return languages.map(function (lang) {
            return {
                value: lang.code,
                label: lang.label ? lang.label : lang.code,
            };
        });
    }

    function isLoaded() {
        return Object.keys(table).length !== 0;
    }

    globalThis.IWikiI18n = {
        init,
        t,
        isLoaded,
        detectLanguageCode,
        detectIsoLanguageCode,
        normalizeLanguageCode,
        normalizeIsoLanguageCode,
        setLocale,
        getLocale,
        getLocales,
        getUiLanguageOptions,
        getExplanationLanguageOptions,
    };
})();
