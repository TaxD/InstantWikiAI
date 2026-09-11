// Shared renderer for the content-script popup and standalone answer window.
// Build the browser script with npm run build; never load code from a CDN.
import MarkdownIt from "markdown-it";
import footnote from "markdown-it-footnote";
import taskLists from "markdown-it-task-lists";
import { katex as mathPlugin } from "@mdit/plugin-katex";
import katex from "katex";
import hljs from "highlight.js/lib/common";
import DOMPurify from "dompurify";
import styles from "./markdown.css";

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[char]);
}

const mathOptions = {
    output: "mathml", throwOnError: false, trust: false,
    strict: "ignore", maxSize: 20, maxExpand: 1000,
};
const parser = new MarkdownIt({
    html: true, linkify: true,
    highlight(code, language) {
        return hljs.getLanguage(language)
            ? hljs.highlight(code, { language, ignoreIllegals: true }).value : "";
    },
}).use(footnote).use(taskLists, { label: true }).use(mathPlugin, {
    ...mathOptions, delimiters: "all",
});

// Keep wide tables inside the answer's width and reachable by keyboard.
parser.renderer.rules.table_open = () =>
    '<div class="iwiki-table" tabindex="0"><table>\n';
parser.renderer.rules.table_close = () => "</table></div>\n";
parser.renderer.rules.heading_open = (tokens, index, options, env, self) => {
    const slug = tokens[index + 1].content.toLowerCase()
        .replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s+/g, "-");
    env.headings ??= new Map();
    const count = env.headings.get(slug) || 0;
    env.headings.set(slug, count + 1);
    tokens[index].attrSet("id", `iwiki-${slug}${count ? `-${count}` : ""}`);
    return self.renderToken(tokens, index, options);
};
const fence = parser.renderer.rules.fence;
parser.renderer.rules.fence = (tokens, index, options, env, self) => {
    if (/^(math|latex|tex)$/i.test(tokens[index].info.trim())) {
        return katex.renderToString(tokens[index].content, { ...mathOptions, displayMode: true });
    }
    return fence(tokens, index, options, env, self);
};

// HTML supports <br>, <details>, <sup>, etc.; model output remains untrusted.
DOMPurify.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName === "style") {
        data.keepAttr = /^text-align:\s*(left|center|right);?$/i.test(data.attrValue);
    }
    if (data.attrName === "href") {
        data.keepAttr = /^(https?:\/\/|mailto:|#)/i.test(data.attrValue);
    }
    if (data.attrName === "src") {
        data.keepAttr = /^https?:\/\//i.test(data.attrValue);
    }
});
DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A" && node.hasAttribute("href") && !node.getAttribute("href").startsWith("#")) {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
    }
    if (node.tagName === "IMG") {
        node.setAttribute("loading", "lazy");
        node.setAttribute("referrerpolicy", "no-referrer");
    }
    if (node.tagName === "INPUT") {
        node.setAttribute("type", "checkbox");
        node.setAttribute("disabled", "");
    }
});

function renderMarkdown(source) {
    if (!source) return "";
    return DOMPurify.sanitize(parser.render(source, { docId: "iwiki" }), {
        USE_PROFILES: { html: true, mathMl: true },
        ADD_TAGS: ["semantics", "annotation"],
        FORBID_TAGS: ["style", "form", "button", "textarea", "select", "option", "video", "audio"],
        FORBID_ATTR: ["name", "srcset", "autofocus", "form", "action"],
    });
}

function renderDiagrams(element) {
    for (const code of element.querySelectorAll("pre > code.language-mermaid")) {
        const frame = document.createElement("iframe");
        frame.className = "iwiki-diagram";
        frame.title = "Mermaid diagram";
        frame.setAttribute("sandbox", "allow-scripts");
        frame.src = chrome.runtime.getURL("src/diagram.html") + "#" + encodeURIComponent(code.textContent);
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Mermaid";
        const pre = code.parentElement;
        pre.replaceWith(frame, details);
        details.append(summary, pre);
    }
}

// Coalesce streamed chunks into one Markdown/DOM update per frame.
function createStreamRenderer(element) {
    let frame = null;
    let latest = "";
    // Fragment navigation must stay inside the popup's shadow root.
    element.addEventListener("click", (event) => {
        const link = event.target.closest("a[href^='#']");
        if (!link) return;
        event.preventDefault();
        let id;
        try { id = decodeURIComponent(link.getAttribute("href").slice(1)); }
        catch { return; }
        const target = [...element.querySelectorAll("[id]")]
            .find((node) => node.id === id || node.id === `iwiki-${id}`);
        if (!target) return;
        element.scrollTop += target.getBoundingClientRect().top - element.getBoundingClientRect().top;
        target.setAttribute("tabindex", "-1");
        target.focus({ preventScroll: true });
    });
    const cancel = () => {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
    };
    return {
        update(markdown) {
            latest = markdown;
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                element.innerHTML = renderMarkdown(latest) + '<span class="iwiki-cursor"></span>';
            });
        },
        finish(markdown, emptyHtml = "") {
            cancel();
            element.innerHTML = renderMarkdown(markdown) || emptyHtml;
            renderDiagrams(element);
        },
        cancel,
    };
}

globalThis.IWikiMarkdown = { escapeHtml, render: renderMarkdown, createStreamRenderer, styles };
