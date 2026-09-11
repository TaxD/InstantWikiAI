// Run with npm test after npm ci and npm run build. No credentials needed.
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { JSDOM } = require("jsdom");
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
    const dom = new JSDOM('<!doctype html><div class="iwiki-body">loading</div>', {
        url: "https://example.com/", runScripts: "outside-only",
    });
    const { window } = dom;
    window.requestAnimationFrame = (fn) => { frames.set(++frameId, fn); return frameId; };
    window.cancelAnimationFrame = (id) => frames.delete(id);
    window.chrome = { runtime: { getURL: (file) => `https://extension.test/${file}` } };
    vm.runInContext(source("vendor/markdown.js"), dom.getInternalVMContext());
    const md = window.IWikiMarkdown;
    const element = window.document.querySelector(".iwiki-body");
    const renderer = md.createStreamRenderer(element);
    for (let i = 0; i < 100; i++) renderer.update(`Chunk ${i}`);
    assert.equal(frames.size, 1);
    assert.equal(element.innerHTML, "loading");
    const paint = frames.values().next().value;
    frames.clear();
    paint();
    assert.equal(element.querySelector("p").textContent, "Chunk 99");
    assert.ok(element.querySelector(".iwiki-cursor"));
    renderer.update("stale");
    renderer.cancel();
    assert.equal(frames.size, 0, "finish/error/close must cancel pending paints");
    renderer.update("retry");
    assert.equal(frames.size, 1, "rendering must work again after cancellation");
    renderer.cancel();
    assert.equal(md.escapeHtml('"<&>\''), "&quot;&lt;&amp;&gt;&#39;");
    element.innerHTML = md.render('[link](https://example.com/"onclick="alert)');
    assert.equal(element.querySelector("a").target, "_blank");
    assert.equal(element.querySelector("a").getAttribute("onclick"), null);
    assert.equal(element.querySelector("a").rel, "noopener noreferrer");
    assert.ok(!md.render("[link](javascript:alert)").includes("<a "));
    element.innerHTML = md.render("**Bold**\n- Item\n```js\n<x>\n```");
    assert.equal(element.querySelector("strong").textContent, "Bold");
    assert.equal(element.querySelector("li").textContent, "Item");
    assert.equal(element.querySelector("pre code").textContent, "<x>\n");

    const fixture = readFileSync(path.join(__dirname, "markdown.md"), "utf8");
    element.innerHTML = md.render(fixture.replace(/\n/g, "\r\n"));
    assert.equal(element.querySelectorAll("h1,h2,h3,h4,h5,h6").length, 6);
    assert.equal(element.querySelectorAll("table tbody tr").length, 2);
    assert.equal(element.querySelectorAll("table tr:first-child th").length, 3);
    assert.equal(element.querySelector("th:nth-child(2)").style.textAlign, "center");
    assert.equal(element.querySelector("td:nth-child(3)").style.textAlign, "right");
    assert.equal(element.querySelector("td code").textContent, "a|b");
    assert.ok(element.querySelector(".iwiki-table[tabindex='0']"));
    assert.ok(element.querySelector("ul ol ul"));
    assert.ok(element.querySelector("ol[start='3']"));
    assert.ok(element.querySelector("blockquote blockquote"));
    assert.equal(element.querySelectorAll("input[type='checkbox'][disabled]").length, 2);
    assert.equal(element.querySelectorAll("input:checked").length, 1);
    assert.ok(element.querySelector("s"));
    assert.ok(element.querySelector("strong em, em strong"));
    assert.ok(element.querySelector("hr"));
    assert.ok(element.querySelector("details summary"));
    assert.ok(element.querySelector("sup:not(.footnote-ref)"));
    assert.ok(element.querySelector("sub"));
    assert.equal(element.querySelector("img").alt, "Example diagram");
    assert.equal(element.querySelector("img").getAttribute("referrerpolicy"), "no-referrer");
    assert.ok(element.querySelector("a[href='https://example.com/reference']"));
    assert.ok(element.querySelector("a[href='mailto:hello@example.com']"));
    assert.ok(element.querySelector(".footnotes .footnote-item"));
    assert.equal(element.querySelectorAll("math").length, 5);
    assert.ok(element.querySelector("math mfrac"));
    assert.ok(element.querySelector("math semantics annotation[encoding='application/x-tex']"));
    assert.ok(element.querySelector("code .hljs-keyword"));
    assert.ok([...element.querySelectorAll("code")].some((node) => node.textContent === "**literal** [link](https://example.com)"));
    const noteLink = element.querySelector(".footnote-ref a");
    const noteId = noteLink.getAttribute("href").slice(1);
    noteLink.click();
    assert.equal(window.document.activeElement.id, noteId);
    assert.equal(window.location.hash, "");

    // Code fences stay literal, including during streaming and with unknown languages.
    for (const code of ["```unknown\n**literal**\n| A | B |", "~~~~c++\n<x>\n~~~~", "    <x>\n"] ) {
        element.innerHTML = md.render(code);
        assert.ok(element.querySelector("pre code"));
        assert.equal(element.querySelector("pre strong, pre table, pre x"), null);
    }
    assert.ok(md.render("CB0").includes("CB0"), "text must never collide with code placeholders");
    assert.ok(!md.render("Price $5 and $10; `\\(x\\)`; `$$y$$`").includes("<math"));
    assert.ok(md.render("$$\\notARealCommand{x}$$").includes("notARealCommand"));
    element.innerHTML = md.render("Title\n=====\n\nSubtitle\n---\n\nA | B\n--- | ---\nx | y");
    assert.equal(element.querySelector("h1").textContent, "Title");
    assert.equal(element.querySelector("h2").textContent, "Subtitle");
    assert.equal(element.querySelectorAll("table td").length, 2);
    for (let end = 0; end <= fixture.length; end += 17) {
        assert.doesNotThrow(() => md.render(fixture.slice(0, end)));
    }

    const hostile = `<script>alert(1)</script><iframe src="https://evil.test"></iframe>
<style>body{display:none}</style><img src="https://example.com/x" onerror="alert(1)">
<a href="jav&#x61;script:alert(1)">bad</a><a href="data:text/html,bad">data</a>
<a href="https://example.com" style="position:fixed;inset:0" onclick="alert(1)">ok</a>
<svg onload="alert(1)"><a href="javascript:alert(1)">svg</a></svg>
<input type="text" autofocus><form action="https://evil.test"><button>send</button></form>
<img srcset="https://evil.test 2x"><img src="file:///secret"><a href="//evil.test">relative</a>`;
    element.innerHTML = md.render(hostile);
    assert.equal(element.querySelector("script,iframe,style,svg,form,button,[onclick],[onerror],[onload],[autofocus],[srcset],[style]"), null);
    assert.ok([...element.querySelectorAll("a[href]")].every((a) => /^(https?:\/\/|mailto:|#)/.test(a.getAttribute("href"))));
    assert.ok([...element.querySelectorAll("input")].every((input) => input.type === "checkbox" && input.disabled));
    element.innerHTML = md.render(String.raw`$\href{javascript:alert(1)}{bad}$`);
    assert.equal(element.querySelector("a[href]"), null);

    renderer.update("stale");
    renderer.finish("```mermaid\ngraph TD\n A --> B\n```");
    assert.equal(frames.size, 0);
    assert.equal(element.querySelector(".iwiki-cursor"), null);
    const diagram = element.querySelector("iframe");
    assert.equal(diagram.getAttribute("sandbox"), "allow-scripts");
    assert.equal(decodeURIComponent(new URL(diagram.src).hash.slice(1)), "graph TD\n A --> B\n");
    assert.ok(element.querySelector("details pre code.language-mermaid"));
    renderer.finish("", '<p class="iwiki-muted">Empty</p>');
    assert.equal(element.textContent, "Empty");
    dom.window.close();
    console.log("Passed: model routing, reasoning, Fast mode, streaming, Markdown/GFM, math, diagram embedding, and HTML/URL safety.");
}

check().catch((error) => { console.error(error); process.exitCode = 1; });
