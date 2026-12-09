# Migration dashboard

Run `node scripts/skill.mjs dashboard start` to open the active session. Run `dashboard stop` to stop its local server. Use `session next` or `session show` to pick up after reopening. Every question is recorded in the session and review answers retain their screenshot files across dashboard restarts.

## Preview the port

1. Prepare an UXP Playground checkout with `npm ci` and `npm run vendor`. Use the Node version required by that checkout.
2. Run `node scripts/skill.mjs preview --playground /absolute/path/to/uxp-playground` after each plugin build. You can set `CEP_TO_UXP_PLAYGROUND` instead. A successful explicit checkout selection is reused across migrations in the same state directory. If required, pass `--plugin /path/to/built/plugin` and `--theme dark|darkest|medium|light|lightest`.
3. Use the panel and shared width controls and open equivalent screens by interacting with both frames. When native host testing is available and approved, repeat the comparison in the selected Adobe host.

The CEP frame serves the built MainPath and its local assets from the extension root. It can render browser-compatible parts of CEP. ExtendScript, CEP Node and Adobe panel APIs require the real host. The UXP frame uses a fresh build of the checked-out Playground's `src/core/buildPreview.ts`, `src/runtime` assets and generated vendor files. Linked local HTML pages are rendered as separate preview documents so navigation can be exercised. A native panel that used several CEP documents still needs real host routing. Each preview is sandboxed. Requests for CEP assets are limited to file types served by the adapter and stay inside the extension root.

After updating the Playground checkout, run its vendor build if required and rerun `preview --playground /absolute/path/to/uxp-playground`. The command reads the current checkout and creates new preview documents. **Reload previews** in the dashboard reopens the last generated documents. The adapter in `scripts/lib/preview.mjs` is the integration point for upstream changes to paths or the preview API. Use a checkout with Playground’s WebView renderer to preview local `plugin:/` pages and its simulated message bridge. Older checkouts use the legacy local frame preview. Verify Adobe host behavior in the actual app.

## Documentation refresh

Run `node scripts/skill.mjs docs` after the user confirms the selected host. The command saves readable files and `summary.json` under the session’s `docs/` directory, shows progress per page, and prints the summary path. It fetches Adobe’s shared UXP references and the selected app’s DOM references. The CLI requires both the manifest reference and the selected host’s API reference to be readable. Last-known-good cache entries are marked cached and retain their original retrieval time. Pages with no live or cached result are marked unavailable. If the required pages cannot be retrieved, retry and use `docs --skip` only as a recorded fallback to the bundled references. Verify each host call against its reference and the target host version.

For a manual refresh outside a guided session, use `node scripts/refresh-docs.mjs --host PS|ID|premierepro|ame --out /path/to/docs`. The four names are alternative values.

## Port inventory and verification

Use `node scripts/skill.mjs coverage` to read the current inventory. The initial scan adds panel entrypoints and readable bridge calls. Add the missing screens, states and action call sites after inspecting the source.

```bash
node scripts/skill.mjs coverage --id settings-providers --kind screen \
  --label "Settings / Providers" --source "src/settings.ts:51" --status pending
node scripts/skill.mjs coverage --review-inventory --evidence "Reviewed each source view, dialog, control and host call."
node scripts/skill.mjs coverage --id settings-providers --status ported
node scripts/skill.mjs coverage --id settings-providers --status verified \
  --evidence "Compared the CEP and UXP provider tab in Adobe at matched widths and theme. Checked keyboard, labels, fonts, colors, icons and field states."
```

Use `uncovered` only for a measured host limitation. Pass the original `--source`, an `--evidence` reason and `--replacement` explaining the workaround or effect on the user. Add `--reference` with a documentation URL when one supports the finding. Keep unfinished features pending. The dashboard shows ported and verified counts and exports `COMPATIBILITY.md` into the project. Final review requires implemented items to be verified when the automatic Adobe check succeeds. When desktop testing is skipped or blocked, review can proceed with ported items and their verification gaps visible. The user explicitly approves any listed limitations. If new gaps or evidence change the report after approval, ask for another review.

Match the CEP and UXP view at the same width, height, theme and state. Open the same menus and settings panes, use the same document or sequence, and compare interaction and output. For native UXP, verify text wrapping, typography, zoom and scroll bounds, margins, focus, default and pressed styles, icon fill, and stacked dialogs. A browser mock cannot validate playback, editing operations, credentials or host permissions. Record the observed result in `check --evidence`.

## Optional Adobe app check

After the browser comparison, `session next` offers a separate desktop check. Use `adobe-check --capability available --agent "<current agent app>"` to publish the choice, or `adobe-check --capability unavailable` to show “Step unavailable in your agent” and continue. Before opening or connecting to an Adobe app or UXP Developer Tools, wait for the automatic option to be selected. Use existing access when available. Before each action requiring permission, run `adobe-check --progress waiting --task "<specific action and why>"` as a separate command before triggering the prompt. Tell the user where to approve it. Once approved, run `adobe-check --progress running --task "<current check>"`. If permission is already granted, publish running directly. Use `adobe-check --result blocked --evidence "<specific blocker>"` if approval is denied or the tools become unavailable. Use `--result verified` with the checks observed in Adobe after a successful run. For macOS manifest selection, prefer the accessible file picker. With the picker focused, use Command+Shift+G and enter the absolute path to the built manifest, then confirm with Open. This path requires no screenshot when the agent can inspect and control the picker through accessibility. If a screenshot fails, use that route when available. If loading is still blocked, record manifest loading as blocked, include the absolute path to the built manifest, and offer to continue review with manual Adobe results. Opening the apps alone does not verify the plugin.

## Agent and browser setup

Use the same installed skill directory from any shell-capable agent. The CLI uses Node and emits JSON, while the dashboard uses regular local HTTP, radio inputs and file uploads. `dashboard start --no-open` prints a URL without opening a window. Use `start --mode chat` if the agent cannot run a loopback server on the computer where the browser is available. Commands accept explicit session paths. Multiple agents can resume a project using the same session folder and a single active writer.

## Upstream attribution

The session server, command handlers, dashboard components, and pinned installer adapter derive from UXP Assistant under the MIT license. The workflow, preview integration and migration workspace are specific to CEP to UXP. The pinned Bolt starter is from Hyper Brew LLC under the MIT license. This skill integrates UXP Playground through the developer's checkout.
