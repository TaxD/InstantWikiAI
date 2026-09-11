// Sandboxed page: no extension APIs, parent DOM access, or network.
import mermaid from "mermaid";

const container = document.getElementById("diagram");
const source = decodeURIComponent(location.hash.slice(1));
const appearance = matchMedia("(prefers-color-scheme: dark)");
async function render() {
    mermaid.initialize({
        startOnLoad: false, securityLevel: "strict",
        theme: appearance.matches ? "dark" : "default",
        // Protect security settings from model-supplied directives/frontmatter.
        secure: ["secure", "securityLevel", "startOnLoad", "maxTextSize", "maxEdges", "themeCSS"],
        maxTextSize: 50000, maxEdges: 500,
        suppressErrorRendering: true,
    });
    try {
        const { svg } = await mermaid.render("iwiki-diagram", source, container);
        container.innerHTML = svg;
    } catch {
        const fallback = document.createElement("pre");
        fallback.textContent = source;
        container.replaceChildren(fallback);
    }
}
appearance.addEventListener("change", render);
render();
