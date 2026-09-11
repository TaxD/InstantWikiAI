# InstantWiki AI


https://github.com/user-attachments/assets/0951b9e6-bebd-4288-b5d9-d16098596ec7


A Chrome extension: select any text on a page, press the **"I" button** that appears, and GPT explains the concept in real time — **using the full page as context**.

## Installation

1. Open `chrome://extensions` in Chrome
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select this folder (`InstantWikiAI`)
4. Click the InstantWiki toolbar icon, enter your **API key** (or sign in with ChatGPT), and pick a model/language

## Usage

- Drag-select a word or phrase on any web page → click the `I` button that appears → read the explanation popup
- Use **Regenerate** at the bottom of the popup to ask again
- Answers support Markdown tables (including alignment and horizontal scrolling), headings, nested lists, task lists, quotes, links/images, footnotes, strikethrough, and highlighted code. LaTeX math supports `$…$`, `$$…$$`, `\(…\)`, `\[…\]`, and math/latex/tex fences. Mermaid fences become diagrams when streaming finishes; their source remains available in a disclosure below the diagram.
- Safe HTML formatting such as `<br>`, `<details>`, `<sup>`, and `<sub>` is supported. Executable HTML and unsafe URLs are removed. Rendering libraries are bundled locally, and diagrams run in a sandbox with no network access. Unknown code languages and invalid formulas/diagrams remain readable as text.
- Settings, in-page popups, and answer windows automatically follow your system's light/dark appearance, including changes while open.
- Toggle **Fast mode** in settings to request faster processing. The setting saves automatically, defaults to off, and applies to both authentication modes without changing the model or reasoning effort. Requests use `service_tier: "priority"` when on and `"default"` when off. Availability depends on your model/account, and enabling it increases API cost or ChatGPT credit usage. See [API Fast mode](https://developers.openai.com/api/docs/guides/priority-processing) and [Codex Fast mode](https://learn.chatgpt.com/docs/agent-configuration/speed).

## Sign in with ChatGPT (unofficial)

"Sign in with ChatGPT" reuses the OAuth flow (PKCE) used by the Codex CLI.

- Flow: OAuth login at `auth.openai.com` → access token issued → answers are requested from
  `https://chatgpt.com/backend-api/codex/responses` (with a `chatgpt-account-id` header).
- Tokens are stored only in `chrome.storage.local` (`iwiki_oauth`) and are **never passed to the content script (the page)**. They auto-refresh 5 minutes before expiry.
- Signing in opens a new tab; after login the extension intercepts the redirect to `localhost:1455` to capture the auth code (the tab closes automatically). A brief connection-error page may flash — that is expected.
- ⚠️ **This is an unofficial mechanism.** It uses Codex's private client/endpoints rather than an officially supported third-party API, so it **may violate OpenAI's Terms of Service**, and it **can stop working at any time** if OpenAI changes or blocks it (account penalties cannot be ruled out either). Use at your own risk.
- Models in this mode are limited to the subset allowed by your plan (e.g. `gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-6-astra`).

## Notes

- Answers stream from the OpenAI **Responses API** (`/v1/responses`). The model is chosen from a fixed list (`gpt-5.6-sol`, `gpt-5.6-terra`, `gpt-5.6-luna`, `gpt-6-astra`); the default is `gpt-5.6-terra`. Model availability depends on your account and endpoint.
- Reasoning models (GPT-5/6 / o-series) receive the configured **reasoning effort** (`reasoning.effort`, default `low`) instead of `temperature`; other models automatically use `temperature`.
- The API key is stored only in this browser, and API-key-mode requests are sent directly from the browser to `api.openai.com` only.
- To save tokens, at most ~6,000 characters of the page body are sent as context.

## Development

Use Node.js 26+ (or a supported LTS version listed in `package.json`) and run `npm ci`, `npm run build`, then `npm test`. Tests use synthetic responses; no credentials are needed.

The generated files in `src/vendor/` are committed so **Load unpacked** still works without Node.js or a build step. Rebuild and include these files whenever changing the renderer or its dependencies. The build also collects third-party licenses.

## License

[MIT](LICENSE)
