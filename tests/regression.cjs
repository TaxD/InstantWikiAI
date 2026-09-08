// Run with: node tests/regression.cjs (no dependencies or credentials needed).
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = (file) => readFileSync(path.join(__dirname, "../src", file), "utf8");

async function check() {
    let settings = {};
    let request;
    let onMessage;
    const event = { addListener() {} };
    const background = vm.createContext({
        importScripts() {},
        IWikiI18n: {
            init: async () => {}, t: (key) => key, setLocale() {},
            detectLanguageCode: () => "en", detectIsoLanguageCode: () => "en",
            normalizeLanguageCode: (s) => s, normalizeIsoLanguageCode: (s) => s,
        },
        chrome: {
            runtime: { onInstalled: event, onConnect: event,
                onMessage: { addListener(fn) { onMessage = fn; } } },
            action: { onClicked: event },
            contextMenus: { removeAll(fn) { fn(); }, create() {}, onClicked: event },
            storage: { local: { get: async () => ({
                iwiki_settings: settings,
                iwiki_oauth: { accessToken: "test", accountId: "test", exp: Date.now() + 3600000 },
            }) } },
        },
        crypto, TextDecoder,
        fetch: async (url, options) => {
            request = { url, body: JSON.parse(options.body) };
            return new Response('data: {"type":"response.output_text.delta","delta":"OK"}\n\ndata: {"type":"response.completed"}\n\n');
        },
    });
    vm.runInContext(source("background.js"), background);
    let models;
    onMessage({ type: "getModels" }, {}, (res) => { models = res.models; });
    assert.ok(models.includes("gpt-6-astra"));
    assert.equal(vm.runInContext("SETTINGS_DEFAULTS.model", background), "gpt-5.6-terra");
    for (const authMode of ["apiKey", "chatgpt"]) {
        for (const model of models) {
            for (const effort of ["low", "high", "xhigh", "invalid"]) {
                settings = { authMode, apiKey: "test", model, reasoningEffort: effort };
                const messages = [];
                await background.streamExplain({ postMessage: (msg) => messages.push(msg) },
                    { text: "test", context: {} }, new AbortController().signal);
                assert.equal(request.body.model, model);
                assert.equal(request.body.service_tier, "default");
                assert.equal(request.body.reasoning.effort, effort === "invalid" ? "low" : effort);
                assert.ok(!("temperature" in request.body));
                assert.equal(request.url, authMode === "chatgpt"
                    ? "https://chatgpt.com/backend-api/codex/responses"
                    : "https://api.openai.com/v1/responses");
                assert.equal(Array.isArray(request.body.input), authMode === "chatgpt");
                assert.equal(request.body.store, authMode === "chatgpt" ? false : undefined);
                assert.equal(messages[0].delta, "OK");
                assert.equal(messages.at(-1).type, "done");
            }
        }
    }
    for (const authMode of ["apiKey", "chatgpt"]) {
        for (const fastMode of [true, false, undefined, "true", "false", 1]) {
            settings = { authMode, apiKey: "test", model: "gpt-6-astra", reasoningEffort: "high", fastMode };
            await background.streamExplain({ postMessage() {} }, { text: "test" }, new AbortController().signal);
            assert.equal(request.body.service_tier, fastMode === true ? "priority" : "default");
            assert.equal(request.body.model, "gpt-6-astra");
            assert.equal(request.body.reasoning.effort, "high");
        }
    }
    settings = { apiKey: "test", model: "gpt-4.1" };
    await background.streamExplain({ postMessage() {} }, { text: "test" }, new AbortController().signal);
    assert.equal(request.body.temperature, 0.3);
    assert.ok(!("reasoning" in request.body));

    const frames = new Map();
    let frameId = 0;
    const markdown = vm.createContext({
        requestAnimationFrame(fn) { frames.set(++frameId, fn); return frameId; },
        cancelAnimationFrame(id) { frames.delete(id); },
    });
    vm.runInContext(source("markdown.js"), markdown);
    const md = markdown.IWikiMarkdown;
    const element = { innerHTML: "loading" };
    const renderer = md.createStreamRenderer(element);
    for (let i = 0; i < 100; i++) renderer.update(`Chunk ${i}`);
    assert.equal(frames.size, 1);
    assert.equal(element.innerHTML, "loading");
    const paint = frames.values().next().value;
    frames.clear();
    paint();
    assert.equal(element.innerHTML, '<p>Chunk 99</p><span class="iwiki-cursor"></span>');
    renderer.update("stale");
    renderer.cancel();
    assert.equal(frames.size, 0, "finish/error/close must cancel pending paints");
    renderer.update("retry");
    assert.equal(frames.size, 1, "rendering must work again after cancellation");
    renderer.cancel();
    assert.equal(md.escapeHtml('"<&>\''), "&quot;&lt;&amp;&gt;&#39;");
    assert.equal(md.render('[link](https://example.com/"onclick="alert)'),
        '<p><a href="https://example.com/&quot;onclick=&quot;alert" target="_blank" rel="noopener noreferrer">link</a></p>');
    assert.ok(!md.render("[link](javascript:alert)").includes("<a "));
    assert.equal(md.render("**Bold**\n- Item\n```js\n<x>\n```"),
        "<p><strong>Bold</strong></p><ul><li>Item</li></ul><pre><code>&lt;x&gt;</code></pre>");
    console.log("Passed: model routing, reasoning, Fast mode, stream batching/cancellation, Markdown escaping.");
}

check().catch((error) => { console.error(error); process.exitCode = 1; });
