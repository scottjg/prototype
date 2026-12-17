# Deployment

[Claude CAD](../README.md) supports two static builds. Choose one before deploying. Each build replaces `dist/`.

| Target | Build | Chat and access |
| --- | --- | --- |
| [Sponsored demo](#sponsored-demo-on-the-droplet) | `npm run build:demo` | Caddy and the demo proxy enforce sign-in. Users can switch to a personal API key. |
| [GitHub Pages](#github-pages) | `npm run build` | Static files are accessible to site visitors. Each user supplies a personal API key. |

Run `npm ci` from the repository root with Node.js 22 or newer. See [development](development.md) for the local preview and proxy tests. Keep the Python adapter on loopback and out of both deployments.

## Sponsored demo on the Droplet

One shared password unlocks the editor and the chat proxy for 24 hours in the same browser. Caddy checks the session before serving static files. The proxy checks the same secure, HTTP-only cookie on every API request. Sign out at the bottom of the Claude sidebar to end the session and clear the personal API key saved in this tab and on this device. Save any work first.

The [demo](https://demo.taco.cc/) checks `GET /api/demo` for availability. In **Free demo** mode the browser sends chat, PDFs and tool results to this server, which streams the response from Anthropic. The model picker defaults to Opus 5.5 and remembers your free demo selection in this tab separately from personal-key settings. The server accepts only models listed in `site/claude-models.json`, keeps effort at Medium and supplies the system prompt and tools. More expensive models draw on the same shared budget. Board actions still run in the browser. Use the key icon to switch to a personal key. Personal-key requests go directly from the browser to Anthropic. See [personal key storage](#claude-in-the-static-demo).

If sponsored access runs out, the app invites you to enter a key or cancel and keep editing. It keeps the conversation and pending prompt and attachments. Review the workspace before pressing **Send** again, since earlier tool steps may already have run. No prompt is automatically billed to a newly entered key. Refresh to check for restored sponsorship.

### Operating the demo

Run `npm run test:demo` to test the proxy, browser fallback and a button-and-LED schematic change with simulated Claude responses. The browser test stalls the first PCB preview, interrupts layout worker startup and verifies recovery in KiCad. Static builds bundle the router with esbuild so placement can start without additional downloads. `npm run build:demo` produces the public `dist/` tree with the bundled open fonts. The GitHub Pages build and local Python adapter remain independent.

The server uses Caddy for HTTPS, static files and isolation headers. The systemd unit `demo/claude-cad.service` runs `demo/proxy.mjs` under an unprivileged identity on loopback port 6096, with `site/claude-tools.json` and `site/claude-models.json` in the same release. Keep the local Python server and Claude Code credentials off this machine. The password gate requires both Caddy and the proxy. Publishing `dist/` on its own would expose the app without the gate.

To change the shared password, run `ssh -t root@demo.taco.cc /usr/local/sbin/claude-cad-password`. This prompts twice, saves a salted password hash in the root-only file `/etc/claude-cad/access.env` and restarts the proxy. Keep your new password in a password manager. Any proxy restart ends all sessions, including when the sponsorship key changes.

Before enabling sponsorship, create a separate [Anthropic workspace with a monthly spend limit](https://support.claude.com/en/articles/9796807-create-and-manage-workspaces-in-the-claude-console) and a key scoped to that workspace. Everyone with the password shares that budget. The proxy limits requests to 20 per IP and 60 overall per minute, two concurrent calls, and 24 MiB combined request bodies. These limits cannot guarantee a spending ceiling. Each tool round counts separately.

Run these commands separately as needed. The first prompts privately and saves the credential in a root-only environment file outside the site. The second disables sponsorship. Both restart the proxy.

```sh
ssh -t root@demo.taco.cc /usr/local/sbin/claude-cad-key
ssh root@demo.taco.cc /usr/local/sbin/claude-cad-key --disable
```

Once signed in, check [demo availability](https://demo.taco.cc/api/demo) without making a paid call. An enabled response means the proxy has a key and is outside its one-minute billing cooldown. The first model request verifies the key and credits with Anthropic.

## GitHub Pages

Start with the [static preview](development.md#static-preview). Check the browser key flow and first-load isolation before publishing.

### Claude in the static demo

Enter your own [Anthropic API key](https://platform.claude.com/settings/keys) on first launch or choose **Explore without a key** to use the editors and simulator. Pressing Escape also dismisses the dialog. The key icon in the Claude sidebar lets you add, replace or remove a key. If you try to send a message without a key, the dialog reopens and keeps your draft. Press Send again after connecting.

If Anthropic reports low credits or a spending limit, the app offers to replace the key. You can also check billing and keep the current key. The draft and its PDFs stay in the composer. Review any work already done, then press **Send** to retry.

Claude CAD uses `sessionStorage` by default so a refresh keeps the key in the current tab. **Remember on this device** opts into `localStorage` across visits. Scripts on the same origin, including other GitHub Pages projects under the same host, can read browser storage. Only enter a key on a trusted site. For a public demo, use a dedicated origin and a limited API key. Never include a shared secret in the build.

Use the selectors beside **Send** to choose a model and reasoning effort for your next message. Both the static demo and the local Claude Code adapter default to **Opus 5.5** with **Medium** effort. The menu also offers Sonnet 5.5, Haiku 5.5 and Fable 5.2. Access depends on your account. The tab remembers your choices across refreshes, and switching models keeps the conversation. Each message and its tool calls use the same settings.

Submitting a prompt sends it and up to ten recent conversation entries directly to the [Claude Messages API](https://platform.claude.com/docs/en/api/messages/create) using browser `fetch`. Claude can request board details, enclosure code, measurements, rendered images, the current main.c buffer (including unsaved edits), recent UART output and GPIO traces. Keep secrets out of source and logs. Claude CAD executes tools locally and sends results back to Claude, up to ten API requests total per prompt. These requests use the visitor's API credits. Entering a key alone makes no model request.

Attach PDFs with the paperclip or drop them together or in batches into the composer (16 MiB combined). Remove individual files with ×. Sending shares the filenames and full PDFs with Claude through the selected connection. The direct API resends the files on each tool round and approved continuation of that request, which uses API credits. Claude CAD keeps attachments in memory and leaves them out of later conversation history. Reattach files to revisit a drawing. For large or protected files, provide an unlocked excerpt with the relevant package pages.

### Publishing

1. Connect this repository to the intended GitHub repository as `origin` and push `main`.
2. Run `npm run deploy` to build and publish only `dist/` on the `gh-pages` branch. This replaces the published branch contents. Use a dedicated repository.
3. In [Settings → Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site), choose **Deploy from a branch**, select **gh-pages** and **/ (root)**, then save. Use the HTTPS URL shown there. Rerun the deploy command after edits.

**Fonts.** A fresh clone uses Inter, Source Serif 4 and JetBrains Mono. If `.local/hosted-fonts/faces.css` and all six desktop webfonts are present, the build includes those assets in the published branch. They are then downloadable by visitors. The desktop files are excluded from the source branch. Use `npm run deploy:fallback` to publish only the open fonts. Verify redistribution permissions for any supplied assets before publication.

## Other static hosts

For the local chat adapter or a server that sets its own isolation headers, serve `site/` over HTTPS or localhost. Use `dist/` for static GitHub Pages hosting. Apply the isolation headers in `site/_headers` to the page, iframe and all worker assets. The supplied Python server already does this. A static host must support these headers and the 63 MB engine binary. Serve .wasm as application/wasm, .js and .mjs as JavaScript, and kicad/images.tar.gz as raw bytes without Content-Encoding. No VNC or server-side KiCad process is used. The bundled clang.wasm.gz can be served as an opaque gzip file. Opening the HTML directly from disk will not work.

See the [isolation headers](../site/_headers), [Caddy configuration](../demo/Caddyfile), [service unit](../demo/claude-cad.service) and [streaming proxy](../demo/proxy.mjs). The [build script](../tools/build-pages.mjs) also rewrites compressed asset names for static delivery.
