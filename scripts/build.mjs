import { build } from "esbuild";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";

const result = await build({
    entryPoints: ["src/markdown.js", "src/diagram.js"],
    outdir: "src/vendor", bundle: true, minify: true, format: "iife",
    target: "chrome120", loader: { ".css": "text" },
    legalComments: "linked", metafile: true,
});
// Licenses accompany the committed bundles; unpacked installs need no build.
const packages = new Set(Object.keys(result.metafile.inputs)
    .filter((file) => file.includes("node_modules/"))
    .map((file) => file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)[1]));
const notices = [];
for (const directory of [...packages].sort()) {
    const pkg = JSON.parse(await readFile(path.join(directory, "package.json"), "utf8"));
    const licenses = (await readdir(directory)).filter((file) => /^(licen[sc]e|copying|notice)(\.|$)/i.test(file));
    const texts = await Promise.all(licenses.map((file) => readFile(path.join(directory, file), "utf8")));
    notices.push(`${pkg.name}@${pkg.version} (${pkg.license})\n${texts.join("\n")}`);
}
await writeFile("src/vendor/THIRD_PARTY_NOTICES.txt", notices.join("\n\n---\n\n"));
console.log("Built offline Markdown and diagram bundles.");
