# CEP to UXP

An agent skill for migrating an existing Adobe CEP panel to UXP for Photoshop, InDesign, Premiere Pro, or Media Encoder. Follow the work in a local dashboard with side-by-side previews, or stay in chat. The skill reads the CEP project and writes the UXP port to a separate folder.

[Project documentation](https://uxplugins.com/open-source/cep-to-uxp) · [Skill instructions](.claude/skills/cep-to-uxp/SKILL.md) · [Dashboard setup](https://uxplugins.com/open-source/cep-to-uxp/migration-dashboard)

## Install and start

Open your project folder in an agent with file and terminal access. Choose your tool and paste the first message into chat. After installation, start a fresh chat in the same folder and paste the second message.

The agent uses Git and Node.js 20+ behind the scenes. For side-by-side previews, build the CEP panel and set up UXP Playground.

<details>
<summary><strong>Claude Code</strong></summary>

**Install once**

```text
Install cep-to-uxp for Claude Code from
https://github.com/ThisIsMrAli/cep-to-uxp
Clone or reuse a permanent checkout outside my project.
Link its .claude/skills/cep-to-uxp folder into
~/.claude/skills/ without replacing existing installations.
Verify SKILL.md and the scripts through the link.
```

**Start a session**

Open your project in Claude Code. Use the slash command in a new session.

```text
/cep-to-uxp Migrate this CEP panel to Photoshop. Ask me about the UI stack and create the port in a separate folder.
```

</details>

<details>
<summary><strong>Codex</strong></summary>

**Install once**

```text
Install cep-to-uxp for Codex from
https://github.com/ThisIsMrAli/cep-to-uxp
Clone or reuse a permanent checkout outside my project.
Link its .claude/skills/cep-to-uxp folder into
~/.agents/skills/ without replacing existing installations.
Verify SKILL.md and the scripts through the link.
```

**Start a session**

Open your project in Codex. Type $ to find the installed skill.

```text
$cep-to-uxp Migrate this CEP panel to Photoshop. Ask me about the UI stack and create the port in a separate folder.
```

</details>

<details>
<summary><strong>Cursor</strong></summary>

**Install once**

```text
Install cep-to-uxp for Cursor from
https://github.com/ThisIsMrAli/cep-to-uxp
Clone or reuse a permanent checkout outside my project.
Link its .claude/skills/cep-to-uxp folder into
~/.cursor/skills/ without replacing existing installations.
Verify SKILL.md and the scripts through the link.
```

**Start a session**

Open your project in Cursor. In Agent chat, type / and select the skill before adding the request.

```text
/cep-to-uxp Migrate this CEP panel to Photoshop. Ask me about the UI stack and create the port in a separate folder.
```

</details>

<details>
<summary><strong>Gemini CLI</strong></summary>

**Install once**

```text
Install cep-to-uxp for Gemini CLI from
https://github.com/ThisIsMrAli/cep-to-uxp
Clone or reuse a permanent checkout outside my project.
Link its .claude/skills/cep-to-uxp folder into
~/.gemini/skills/ without replacing existing installations.
Verify SKILL.md and the scripts through the link.
```

**Start a session**

Open your project in Gemini CLI. Use /skills list to check discovery, then ask for the skill by name.

```text
Use cep-to-uxp to migrate this CEP panel to Photoshop. Ask me about the UI stack and create the port in a separate folder.
```

</details>

For a project-only install, replace ~/ with ./ in the destination. Keep the checkout in place so the link continues to work.

You can choose **Live dashboard** or **Stay in chat** when the session starts. The dashboard runs on loopback, so the browser and agent need access to the same local machine. If the agent pauses, type **continue** in the original chat.

<details>
<summary>Install as a Claude Code plugin</summary>

```text
/plugin marketplace add ThisIsMrAli/cep-to-uxp
/plugin install cep-to-uxp@cep-to-uxp
```

</details>

<details>
<summary>Optional terminal installation</summary>


The guided workflow requires Node.js 20 or newer and an agent with terminal access. Run the command for your agent.

```bash
npx skills add ThisIsMrAli/cep-to-uxp --skill cep-to-uxp -a cursor
npx skills add ThisIsMrAli/cep-to-uxp --skill cep-to-uxp -a claude-code
npx skills add ThisIsMrAli/cep-to-uxp --skill cep-to-uxp -a codex
```

Use `-a gemini-cli`, `-a windsurf`, `-a github-copilot`, `-a continue`, or `-a opencode` for those agents. Add `-g` for a global install. From a local clone, use `.` in place of the GitHub repository name.

</details>

## What happens during a migration

1. **Scan and choose.** Pick the target Adobe app, UI framework, WebView setting, and styling in separate questions. Recommendations come from the source and all available choices remain selectable.
2. **Confirm a separate destination.** Choose an empty folder with the system picker where available, or enter an absolute path. The skill checks for overlap with the source, including linked paths, before creating the port.
3. **Refresh Adobe’s docs and scaffold.** The agent reads the selected host’s API references and the shared UXP limits. The dashboard records live, cached, and unavailable pages. Bolt projects keep their framework’s build, watch, and packaging scripts.
4. **Port and compare.** The agent inventories screens and host actions, implements them, and compares matching states in the CEP and UXP previews at the same width and height.
5. **Validate and review.** Choose whether the agent can test in the Adobe app. Available desktop tools require opt-in and may ask for separate permissions. Request changes with notes and screenshots as often as needed.

The output includes a loadable UXP build, `MIGRATION.md`, and `COMPATIBILITY.md`. The compatibility report records the evidence for checked features, what remains unverified, and any UXP limitations with their workarounds or user-visible impact.

## Prepare the side-by-side previews

The CEP preview uses the extension’s built panel. The UXP preview uses a local UXP Playground checkout. In the Playground directory, install its dependencies and generate its vendor assets using its supported Node version.

```bash
npm ci
npm run vendor
```

Give the agent the checkout’s absolute path. After a plugin build, the agent can refresh the comparison with this command from the CEP-to-UXP repository.

```bash
node .claude/skills/cep-to-uxp/scripts/skill.mjs preview \
  --playground "/absolute/path/to/uxp-playground"
```

Run the preview command again after updating the checkout or rebuilding the port. The dashboard’s **Reload previews** button reloads the last generated previews. Browser previews simulate host behavior. The Adobe check is where you verify behavior such as document edits, timeline actions, and native control rendering.

## Native UI choices

| Source | Recommended route |
| --- | --- |
| Plain HTML and JavaScript | Native UXP HTML and JavaScript |
| TypeScript without a UI framework | Native UXP with a TypeScript build entry |
| React, Vue, or Svelte | The matching Bolt starter with native UXP rendering |
| Browser-dependent UI that needs WebView | WebView as a fallback. Supported host actions still move to UXP APIs. |

The selected target determines the supported host APIs and minimum version. Each packaged plugin targets one Adobe host. See the [host mapping and version floors](.claude/skills/cep-to-uxp/references/hosts.md) and the [native document limits](.claude/skills/cep-to-uxp/references/uxp-document.md).

## Command-line use

Start or resume a guided session from a local clone.

```bash
node .claude/skills/cep-to-uxp/scripts/skill.mjs start --input "/path/to/cep-project"
node .claude/skills/cep-to-uxp/scripts/skill.mjs session next
```

Follow the returned action. Guided commands use `--out` for the **session** directory. The destination question selects the **plugin** directory. Use an explicit session path when working on more than one migration. Set `CEP_TO_UXP_STATE_DIR` to a writable location outside the CEP project if the agent cannot write to the default `~/.cep-to-uxp` directory.

For a standalone scaffold, specify the framework, styling, and host yourself. Standalone tools support Node.js 18 or newer.

```bash
npm run scan -- --input "/path/to/cep-project"
npm run convert -- \
  --input "/path/to/cep-project" \
  --out "/path/to/new-uxp-project" \
  --ui native \
  --design preserve \
  --host PS
npm run validate -- --input "/path/to/new-uxp-project"
```

Standalone conversion writes a scaffold and migration report. Open the generated folder containing `manifest.json` in UXP Developer Tools after implementing the port and building it if required. For standalone mode options, bridge behavior, and host migration details, see the [converter reference](.claude/skills/cep-to-uxp/references/converter-workflow.md).

## Development

```bash
npm ci
npm test
```

The canonical skill lives in [`.claude/skills/cep-to-uxp`](.claude/skills/cep-to-uxp/SKILL.md). The other agent directories link to it. The [development notes](MIGRATION-DEVELOPMENT.md) describe the test coverage. The public site is built from [`docs/index.html`](docs/index.html).

## License

[MIT](LICENSE)
