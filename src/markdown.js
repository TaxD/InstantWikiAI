// InstantWiki AI — minimal, safe Markdown renderer.
// Shared by the content script popup and the answer window (src/answer.html).
// Exposes one global: IWikiMarkdown.
(function () {
    function escapeHtml(s) {
        return String(s)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");
    }

    function renderMarkdown(src) {
        if (!src) return "";
        const codeBlocks = [];
        src = src.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
            codeBlocks.push(
                `<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`,
            );
            return ` CB${codeBlocks.length - 1} `;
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
            const cb = line.match(/^ CB(\d+) $/);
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

    // Coalesce streamed chunks into one Markdown/DOM update per frame.
    function createStreamRenderer(element) {
        let frame = null;
        let latest = "";
        return {
            update(markdown) {
                latest = markdown;
                if (frame !== null) return;
                frame = requestAnimationFrame(() => {
                    frame = null;
                    element.innerHTML = renderMarkdown(latest) +
                        '<span class="iwiki-cursor"></span>';
                });
            },
            cancel() {
                if (frame !== null) cancelAnimationFrame(frame);
                frame = null;
            },
        };
    }

    globalThis.IWikiMarkdown = { escapeHtml, render: renderMarkdown, createStreamRenderer };
})();
