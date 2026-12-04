#!/usr/bin/env node
import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "./lib/args.mjs";
import { assertSafeDestination, convertCep, sanitizeId } from "./lib/convert.mjs";
import { scanCep } from "./lib/scan.mjs";
import { dedupeSupported } from "./lib/hosts.mjs";
import { suggestUi, webviewGuidance } from "./lib/decide.mjs";
import { scaffoldWithInstaller } from "./lib/scaffold.mjs";
import { prepareStarter } from "./lib/starter.mjs";
import { validatePlugin } from "./lib/validate.mjs";
import { sessionCommand } from "./runtime/session.mjs";
import { rememberOut, resolveOut, homeDir } from "./runtime/lib/paths.mjs";
import { nextAction } from "./runtime/lib/next.mjs";
import { assertMigrationCoverage, coverageSignature, dashboardUp, emptySession, mutate, publishAsk, readMerged, setMode, setStep, startSession } from "./runtime/lib/session.mjs";
import { preparePreview } from "./lib/preview.mjs";
import { refreshAdobeDocs } from "./refresh-docs.mjs";

const script = fileURLToPath(import.meta.url);
const command = `node '${script.replaceAll("'", "'\\''")}'`;
const [action, ...argv] = process.argv.slice(2);
const args = parseArgs(argv);
const adobeStep = { id: "adobe-check", label: "Optional Adobe app check", optional: true };
const option = (id, label, detail) => ({ id, label, detail });
const boltApps = { PS: "phxs", ID: "idsn", premierepro: "ppro", ame: "ame" };
const file = (out, name) => path.join(out, name + ".json");
const read = (out, name) => JSON.parse(fs.readFileSync(file(out, name), "utf8"));
const write = (out, name, data) => {
  const temporary = file(out, name) + ".tmp";
  fs.writeFileSync(temporary, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(temporary, file(out, name));
};

try {
  let result;
  if (action === "dashboard") {
    const job = spawnSync(process.execPath, [fileURLToPath(new URL("./runtime/dashboard.mjs", import.meta.url)), ...argv], { stdio: "inherit" });
    process.exitCode = job.status ?? 1;
  } else if (action === "session") {
    result = await sessionCommand(argv);
    if (argv[0] === "done" && !args.stopped) writeCompatibilityReport(resolveOut(args.out));
  } else {
    const out = action === "start" ? start() : resolveOut(args.out);
    if (action === "plan") plan(out);
    if (action === "docs") await docs(out);
    if (action === "scaffold") await scaffold(out);
    if (action === "preview") {
      const manifestRoot = runtimeRoot(read(out, "plan").destination);
      const root = homeDir();
      const config = fs.existsSync(file(root, "playground")) ? read(root, "playground") : {};
      const configured = args.playground || process.env.CEP_TO_UXP_PLAYGROUND || config.checkout;
      const portComplete = readMerged(out).steps.find((step) => step.id === "port")?.status === "done";
      const progress = (doing) => setStep(out, portComplete ? "compare" : "port", "running", doing);
      progress("Preparing the CEP and UXP previews");
      let preview;
      try {
        preview = await preparePreview({ out, manifestRoot, playground: configured, theme: args.theme });
      } catch (error) {
        setStep(out, portComplete ? "compare" : "port", "waiting", error.message);
        throw error;
      }
      if (args.playground) {
        fs.mkdirSync(root, { recursive: true, mode: 0o700 });
        write(root, "playground", { checkout: preview.playground });
      }
      if (portComplete) {
        setStep(out, "compare", "done", "Browser previews updated.");
      } else {
        progress("Interim previews updated. Porting is still in progress.");
      }
    }
    if (action === "adobe-check") adobeCheck(out);
    if (action === "check") check(out);
    if (action === "feedback") feedback(out);
    if (action === "coverage") updateCoverage(out);
    if (!["start", "plan", "docs", "scaffold", "preview", "adobe-check", "check", "feedback", "coverage"].includes(action)) {
      throw new Error("Use start, session, dashboard, plan, docs, scaffold, coverage, preview, adobe-check, check, or feedback.");
    }
    result = { out, ...(action === "coverage" ? { coverage: readMerged(out).coverage } : {}),
      ...(action === "docs" ? { docs: path.join(out, "docs", "summary.json") } : {}), ...nextAction(out, { dashboardUp: dashboardUp(out) }) };
  }
  if (result) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  if (action === "start" && ["EPERM", "EACCES"].includes(error.code) &&
      typeof error.path === "string" && (error.path === homeDir() || error.path.startsWith(homeDir() + path.sep))) {
    console.error("Choose a writable CEP_TO_UXP_STATE_DIR outside the CEP project and reuse it for this session's commands.");
  }
  process.exitCode = 1;
}

function start() {
  if (args.mode !== undefined && !["chat", "dashboard"].includes(args.mode)) throw new Error("Use --mode chat or --mode dashboard.");
  if (typeof args.input !== "string") throw new Error("Pass --input with the CEP project folder.");
  const input = fs.realpathSync(args.input);
  const scan = { ...scanCep(input), requestedInput: input, previewId: crypto.randomBytes(20).toString("hex") };
  if (!scan.extensions.length) throw new Error("The CEP manifest defines no dispatchable extensions.");
  const hosts = dedupeSupported(scan.hosts);
  if (!hosts.length) throw new Error("The CEP manifest has no supported UXP host.");
  if (scan.otherManifests?.length && input !== scan.input) {
    throw new Error("Select the extension folder containing the intended CSXS/manifest.xml.");
  }
  const base = path.join(homeDir(), "sessions");
  assertSafeDestination({ input }, homeDir());
  if (!args.out) {
    assertSafeDestination(scan, base);
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
  }
  const out = args.out ? path.resolve(args.out) : fs.mkdtempSync(path.join(base, "migration-"));
  assertSafeDestination(scan, out);
  assertSafeDestination({ input }, out);
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error("Choose an empty session directory, or run session next to resume.");
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  rememberOut(out);
  const questions = [
    { id: "host", kicker: "Target", title: "Choose the Adobe app", prompt: "Which Adobe app will load this UXP plugin?", options: hosts.map((host) => option(host.app, host.name)) },
    { id: "ui", kicker: "Implementation", title: "Choose the UI framework", prompt: "Choose the framework for a native UXP port. The next decision is whether to keep the existing browser UI in a WebView.", options: [
      option("native", "Native HTML and JavaScript", "Build against Adobe’s UXP document with plain HTML, CSS and JavaScript."),
      option("native-ts", "Native HTML and TypeScript", "Keep TypeScript without adding a UI framework. Build the TypeScript to JavaScript for UXP."),
      option("bolt-react", "Bolt UXP with React", "Keep React and rebuild controls for the UXP document using the official Bolt starter."),
      option("bolt-vue", "Bolt UXP with Vue", "Keep Vue and rebuild controls for the UXP document using the official Bolt starter."),
      option("bolt-svelte", "Bolt UXP with Svelte", "Keep Svelte while rewriting browser-dependent controls for the UXP document.")
    ].map((choice) => ({ ...choice, label: choice.id === suggestUi(scan) ? choice.label + " (Recommended)" : choice.label })) },
    { id: "runtime", kicker: "Runtime", title: "Use a WebView?", prompt: "Choose how the panel renders inside Adobe. Native UXP is recommended for every framework.", options: [
      option("no-webview", "No WebView (Recommended)", "Build the panel with the selected framework directly in the UXP document. Replace browser-only components with UXP-compatible controls."),
      option("webview", "Use a WebView", webviewGuidance(scan))
    ] },
    { id: "webview-mode", when: { runtime: "webview" }, kicker: "WebView fallback", title: "Choose how to reuse the browser UI",
      prompt: "The WebView uses the CEP UI’s existing framework and toolchain. The native framework choice applies when building without a WebView.", options: [
        option("retarget", "Retarget the editable CEP UI", "Keep the existing browser UI and migrate its host actions to the UXP bridge."),
        option("keep", "Keep the compiled CEP bundle", "Use the built page as a temporary scaffold. Interactive CEP host calls need a separate port.")
      ] },
    { id: "design", kicker: "Appearance", title: "Choose the panel styling", prompt: "How should controls look after the port?", options: [
      option("preserve", "Match CEP styling", "Recreate the existing appearance for each screen and state."),
      option("spectrum", "Use Spectrum controls", "Keep the original screens, labels and actions while using Adobe’s controls.")
    ] },
    { id: "destination", kicker: "Destination", title: "Choose the new UXP project folder", prompt: "Choose an empty destination with the system folder picker, or enter the absolute path to a new or empty folder outside the CEP project.", input: "text", maxLength: 4096 }
  ];
  const steps = [
    { id: "prepare", label: "Scan CEP" },
    { id: "plan", label: "Choose migration", command: command + " plan" },
    { id: "confirm", label: "Confirm destination" },
    { id: "docs", label: "Refresh Adobe docs", command: command + " docs" },
    { id: "scaffold", label: "Create UXP project", command: command + " scaffold" },
    { id: "port", label: "Port screens and actions", say: "Read MIGRATION.md and inventory every CEP screen, settings tab, state and host action with the coverage command. Mark this step running with session step --id port --status running --doing <specific screen or action>. Update it at each milestone. Port the inventory, build, show interim previews, and record item status. Mark port done only after completing the inventory and implementing every item." },
    { id: "compare", label: "Compare live previews", command: command + " preview" },
    adobeStep,
    { id: "check", label: "Validate build and record evidence", say: "Run skill.mjs check --evidence describing browser checks, any Adobe results, and remaining verification gaps." },
    { id: "try", label: "Review changes", command: command + " feedback" },
    { id: "done", label: "Complete" }
  ];
  const report = {
    addon: scan.bundle.name, addonPath: scan.input, steps, askSteps: { confirm: "confirm", review: "try" },
    findings: scan.warnings.map((message, index) => ({ id: `scan-${index}`, message, severity: "warn" }))
  };
  write(out, "scan", scan);
  write(out, "report", report);
  fs.writeFileSync(path.join(out, "report.md"), `# ${scan.bundle.name} migration\n\nSource: ${scan.input}\n\n${scan.warnings.map((line) => "- " + line).join("\n")}\n`);
  write(out, "questions", questions);
  startSession(out, report);
  mutate(out, (draft) => {
    const screens = scan.extensions;
    const calls = [...new Set([...scan.evalTsNames, ...scan.evalScripts.filter((item) => item.length <= 240 && !item.includes("\n"))])];
    draft.coverage = [
      ...screens.map((entry, index) => ({ id: `panel-${index + 1}`, kind: "screen", label: entry.menu || entry.id, source: entry.mainPath, status: "pending" })),
      ...calls.map((label, index) => ({ id: `call-${index + 1}`, kind: "action", label, status: "pending" }))
    ];
  });
  if (args.mode) setMode(out, args.mode);
  return out;
}

function answers(out) {
  return Object.fromEntries(readMerged(out).asks.filter((ask) => ask.status === "answered").map((ask) => [ask.id, ask.answer]));
}

function destinationCheck(scan, destination, out) {
  if (typeof destination !== "string" || !path.isAbsolute(destination)) throw new Error("Select an absolute destination path.");
  const target = path.resolve(destination);
  assertSafeDestination(scan, target);
  if (scan.requestedInput) assertSafeDestination({ input: scan.requestedInput }, target);
  assertSafeDestination({ input: out }, target);
  if (fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("Enter the destination's actual path.");
  if (fs.existsSync(target) && fs.readdirSync(target).length) throw new Error("The destination must be empty.");
  return target;
}

function plan(out) {
  const scan = read(out, "scan");
  const choices = answers(out);
  const { host, ui: implementation, runtime, design, destination } = choices;
  const questions = read(out, "questions");
  const separateRuntime = questions.some((item) => item.id === "runtime");
  const ui = separateRuntime && runtime === "webview" ? choices["webview-mode"] : implementation;
  if (!host || !ui || !design || !destination || (separateRuntime && !runtime)) {
    throw new Error("Answer all migration questions first.");
  }
  let target;
  try {
    target = destinationCheck(scan, destination, out);
  } catch (error) {
    const question = read(out, "questions").find((item) => item.id === "destination");
    publishAsk(out, { ...question, prompt: error.message + " " + question.prompt });
    return;
  }
  write(out, "plan", { host, ui, design, destination: target });
  const label = (id, value) => questions.find((item) => item.id === id).options.find((item) => item.id === value).label.replace(/ \(Recommended\)$/, "");
  const panel = label(separateRuntime && runtime === "webview" ? "webview-mode" : "ui", ui);
  const runtimeLine = separateRuntime ? `\nRuntime · ${label("runtime", runtime)}` : "";
  setStep(out, "plan", "done", `${label("host", host)} · ${panel}`);
  publishAsk(out, {
    id: "confirm", kicker: "Review plan", title: "Confirm migration",
    prompt: `Review the plan for ${scan.bundle.name}.\nAdobe app · ${label("host", host)}\nPanel · ${panel}${runtimeLine}\nStyling · ${label("design", design)}\nDestination · ${target}`,
    options: [option("build", "Create UXP project"), { ...option("stop", "Stop migration"), ends: true }]
  });
}

async function docs(out) {
  if (answers(out).confirm !== "build") throw new Error("Confirm the migration first.");
  const { host } = read(out, "plan");
  const target = path.join(out, "docs");
  setStep(out, "docs", "running", "Fetching shared UXP and selected host documentation");
  const summary = await refreshAdobeDocs({
    host, out: target, cache: path.join(homeDir(), "docs-cache"),
    onProgress: ({ id, freshness, done, total }) => setStep(out, "docs", "running", undefined, {
      doing: `${id} · ${freshness}`, progress: { done, total }, silent: true
    })
  });
  mutate(out, (draft) => {
    draft.docs = { ...summary, path: path.join(target, "summary.json") };
    draft.addon.fetchedAt = summary.fetchedAt;
  });
  const detail = `${summary.fresh.length} live · ${summary.stale.length} cached · ${summary.failed.length} unavailable`;
  if (!summary.ok && !args.skip) {
    const networkBlocked = summary.pages.some((page) => page.required && !page.ok &&
      /\b(?:ENOTFOUND|EAI_AGAIN|EACCES|EPERM|ENETUNREACH)\b/.test(page.error || ""));
    setStep(out, "docs", "waiting", networkBlocked ? `${detail} · Network access needed to retry` : detail);
    const retry = networkBlocked
      ? "Retry this docs command once with the current agent's network permission mechanism, if available."
      : "Retry the docs command.";
    throw new Error(`Required Adobe docs are unavailable. See ${path.join(target, "summary.json")}. ${retry} If still unavailable, run docs --skip to record the bundled-reference fallback.`);
  }
  setStep(out, "docs", summary.ok ? "done" : "skipped", summary.ok ? detail : detail + " · Bundled references used");
}

async function scaffold(out) {
  if (answers(out).confirm !== "build") throw new Error("Confirm the migration first.");
  if (!["done", "skipped"].includes(readMerged(out).steps.find((step) => step.id === "docs").status)) throw new Error("Run docs first.");
  const scan = read(out, "scan");
  const plan = read(out, "plan");
  const project = destinationCheck(scan, plan.destination, out);
  setStep(out, "scaffold", "running", "Preparing the migration in a staging folder");
  const parent = path.dirname(project);
  fs.mkdirSync(parent, { recursive: true });
  const staging = fs.mkdtempSync(path.join(parent, ".cep-to-uxp-"));
  try {
    setStep(out, "scaffold", "running", "Copying the CEP migration materials into staging");
    const migration = path.join(staging, "migration");
    const result = convertCep({ ...plan, input: scan.input, out: migration, guided: true });
    if (result.exitCode) throw new Error("The selected migration is blocked.");
    let product = migration;
    if (plan.ui.startsWith("bolt-")) {
      setStep(out, "scaffold", "running", "Creating the original Bolt starter");
      ({ folder: product } = await withInstallerOutput(() => scaffoldWithInstaller(staging, {
        folderName: path.basename(project) === "migration" ? "uxp-plugin" : path.basename(project),
        displayName: scan.bundle.name,
        id: sanitizeId(scan.bundle.id, "com.example.migrated-panel"),
        framework: plan.ui.slice(5), app: boltApps[plan.host], hybrid: false, webview: false,
        onActivity: (doing) => setStep(out, "scaffold", "running", doing)
      })));
      prepareStarter(product, { framework: plan.ui.slice(5) });
      configureBoltMigration(product, migration, result.report);
      const sidecar = path.join(product, "migration");
      fs.mkdirSync(sidecar);
      for (const name of ["PORT.md", "cep-src", "uxp-tailwind.cjs", "patch-react-doc.mjs"]) {
        fs.renameSync(path.join(migration, "bolt", name), path.join(sidecar, name));
      }
      for (const name of fs.readdirSync(migration)) {
        if (["bolt", "index.html", "manifest.json"].includes(name)) continue;
        fs.renameSync(path.join(migration, name), path.join(sidecar, name));
      }
      fs.copyFileSync(path.join(sidecar, "MIGRATION.md"), path.join(product, "MIGRATION.md"));
      fs.copyFileSync(path.join(migration, "manifest.json"), path.join(sidecar, "cep-manifest-target.json"));
    }
    setStep(out, "scaffold", "running", "Checking and publishing the new project folder");
    destinationCheck(scan, project, out);
    fs.copyFileSync(path.join(product, "MIGRATION.md"), path.join(out, "report.md"));
    if (fs.existsSync(project)) fs.rmdirSync(project);
    fs.renameSync(product, project);
    setStep(out, "scaffold", "done", project);
  } catch (error) {
    setStep(out, "scaffold", "waiting", error.message);
    throw error;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

async function withInstallerOutput(run) {
  const original = process.stdout.write;
  process.stdout.write = process.stderr.write.bind(process.stderr);
  try {
    return await run();
  } finally {
    process.stdout.write = original;
  }
}

function configureBoltMigration(project, migration, report) {
  const config = path.join(project, "uxp.config.ts");
  const source = fs.readFileSync(config, "utf8");
  const pattern = /const manifest: UXP_Manifest = \{[\s\S]*?\n\};/;
  if (!pattern.test(source)) throw new Error("The pinned Bolt framework changed its manifest declaration.");
  const manifest = read(migration, "manifest");
  fs.writeFileSync(config, source.replace(pattern, () => `const manifest: UXP_Manifest = ${JSON.stringify(manifest, null, 2)};`));
  const pkg = read(project, "package");
  write(project, "package", { ...pkg, version: manifest.version });
  for (const extension of report.scan.extensions) {
    for (const { path: relative } of extension.icons || []) {
      if (!relative || !fs.existsSync(path.join(migration, relative))) continue;
      const target = path.join(project, "public", relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(migration, relative), target);
    }
  }
}

function runtimeRoot(project) {
  if (typeof args.plugin === "string") return path.resolve(args.plugin);
  if (fs.existsSync(path.join(project, "manifest.json"))) return project;
  const dist = path.join(project, "dist");
  if (fs.existsSync(path.join(dist, "manifest.json"))) return dist;
  if (fs.existsSync(dist)) {
    const candidates = fs.readdirSync(dist, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dist, entry.name)).filter((dir) => fs.existsSync(path.join(dir, "manifest.json")));
    if (candidates.length === 1) return candidates[0];
  }
  throw new Error("Build the Bolt plugin and pass --plugin with its manifest folder.");
}

function adobeCheck(out) {
  const session = readMerged(out);
  if (!session.steps.some((step) => step.id === "compare" && step.status === "done")) {
    throw new Error("Complete the browser comparison before the optional Adobe app check.");
  }
  const consent = session.asks.find((ask) => ask.id === "adobe-automation");
  if (args.progress !== undefined) {
    if (consent?.answer !== "automatic" || session.hostCheck) {
      throw new Error("An active Adobe check with automatic consent is required to publish progress.");
    }
    if (!["waiting", "running"].includes(args.progress) || typeof args.task !== "string" || !args.task.trim() || args.result || args.capability) {
      throw new Error("Use --progress waiting|running with --task describing the specific action.");
    }
    const task = args.task.trim();
    const agent = session.hostAutomationAgent || "your agent app";
    const detail = args.progress === "waiting"
      ? `Waiting for permission: ${task}. Review the prompt in ${agent} or macOS, wherever it appears.`
      : task;
    setStep(out, adobeStep.id, args.progress, detail);
    return;
  }
  if (args.result) {
    if (consent?.answer !== "automatic") throw new Error("Get the user’s approval before recording an automated Adobe check.");
    if (!["verified", "blocked"].includes(args.result) || typeof args.evidence !== "string" || !args.evidence.trim()) {
      throw new Error("Use --result verified|blocked and describe what was tested or which permission blocked it with --evidence.");
    }
    recordAdobeCheck(out, args.result, args.evidence);
    return;
  }
  if (session.hostCheck) return;
  if (!["available", "unavailable"].includes(args.capability)) throw new Error("Pass --capability available or unavailable based on your actual native app controls.");

  mutate(out, (draft) => {
    if (!draft.steps.some((step) => step.id === adobeStep.id)) {
      const checkAt = draft.steps.findIndex((step) => step.id === "check");
      draft.steps.splice(checkAt, 0, emptySession([adobeStep]).steps[0]);
    }
    draft.askSteps["adobe-automation"] = adobeStep.id;
  });
  if (args.capability === "unavailable") {
    recordAdobeCheck(out, "unavailable", "Step unavailable in your agent. Adobe host behavior remains unverified unless you provide manual results.");
    return;
  }
  if (consent) return;
  if (typeof args.agent !== "string" || !args.agent.trim()) throw new Error("Pass --agent with the current agent app’s name.");
  const agent = args.agent.trim().slice(0, 80);
  const hostChoice = session.asks.find((ask) => ask.id === "host");
  const host = hostChoice?.options.find((item) => item.id === hostChoice.answer)?.label || "the target Adobe app";
  mutate(out, (draft) => { draft.hostAutomationAgent = agent; });
  publishAsk(out, {
    id: "adobe-automation", title: "Automatically check in Adobe?", kicker: "Optional host check",
    prompt: `Allow ${agent} to use ${host} and UXP Developer Tools to check the port? Automatic checking may require separate permissions. If a permission is needed, return to the original chat in ${agent} and review each permission prompt separately.`,
    options: [
      option("automatic", "Check automatically", "Load the build and test the panel in Adobe."),
      option("manual", "Continue without automation", "Proceed with browser results. You can share your own Adobe checks during review.")
    ]
  });
}

function recordAdobeCheck(out, status, evidence) {
  mutate(out, (draft) => { draft.hostCheck = { status, evidence }; });
  setStep(out, adobeStep.id, status === "verified" ? "done" : "skipped", evidence);
}

function check(out) {
  if (typeof args.evidence !== "string" || !args.evidence.trim()) throw new Error("Pass --evidence describing checks performed and any unverified behavior.");
  const session = readMerged(out);
  if (session.steps.find((step) => step.id === "port")?.status !== "done") throw new Error("Complete the port before recording validation evidence.");
  if (session.steps.find((step) => step.id === "compare")?.status !== "done") throw new Error("Run preview before recording validation evidence.");
  const manual = session.asks.some((ask) => ask.id === "adobe-automation" && ask.answer === "manual");
  if (manual && !session.hostCheck) recordAdobeCheck(out, "manual", "Automatic Adobe checking declined. Manual verification can be recorded separately.");
  if (!manual && !session.hostCheck) throw new Error("Resolve the optional Adobe app check before recording validation.");
  const plan = read(out, "plan");
  const plugin = runtimeRoot(plan.destination);
  setStep(out, "check", "running", "Validating the built UXP plugin and recording Adobe test evidence");
  const result = validatePlugin(plugin, plan.ui.startsWith("bolt-") ? { boltProject: plan.destination } : {});
  if (!result.ok) {
    setStep(out, "check", "waiting", result.errors[0]);
    throw new Error(result.errors.join("\n"));
  }
  mutate(out, (draft) => { draft.validation = { plugin, evidence: args.evidence, warnings: result.warnings }; });
  setStep(out, "check", "done", [args.evidence, ...result.warnings].join("\n"));
  writeCompatibilityReport(out);
}

function updateCoverage(out) {
  if (args["review-inventory"]) {
    if (typeof args.evidence !== "string" || !args.evidence.trim()) {
      throw new Error("Record the source screens, states and action call sites reviewed with --evidence.");
    }
    mutate(out, (draft) => { draft.coverageReviewed = args.evidence.slice(0, 4000); });
    writeCompatibilityReport(out);
    return;
  }
  if (!args.id && !args.status && !args.label) return;
  if (typeof args.id !== "string" || !/^[a-zA-Z0-9._-]{1,100}$/.test(args.id)) throw new Error("Pass --id with a stable screen or action identifier.");
  if (!["pending", "ported", "verified", "uncovered"].includes(args.status)) {
    throw new Error("Pass --status pending, ported, verified, or uncovered.");
  }
  if (["verified", "uncovered"].includes(args.status) && (typeof args.evidence !== "string" || !args.evidence.trim())) {
    throw new Error("Pass --evidence for verified or uncovered entries.");
  }
  mutate(out, (draft) => {
    const entries = (draft.coverage ||= []);
    let entry = entries.find((item) => item.id === args.id);
    if (!entry) {
      if (!["screen", "action"].includes(args.kind) || typeof args.label !== "string" || !args.label.trim()) {
        throw new Error("Add --kind screen|action and --label when adding an inventory item.");
      }
      entry = { id: args.id, kind: args.kind, label: args.label.trim().slice(0, 240) };
      entries.push(entry);
      draft.coverageReviewed = null;
    }
    const source = typeof args.source === "string" ? args.source.slice(0, 300).trim() : entry.source;
    if (args.status === "uncovered" && (!source || typeof args.replacement !== "string" || !args.replacement.trim())) {
      throw new Error("Describe the original --source and the UXP workaround or user-visible consequence with --replacement.");
    }
    if (args.reference && (typeof args.reference !== "string" || !/^https:\/\//.test(args.reference))) {
      throw new Error("Pass an HTTPS documentation link for --reference.");
    }
    entry.status = args.status;
    if (source) entry.source = source;
    entry.replacement = args.status === "uncovered" ? args.replacement.slice(0, 4000) : "";
    entry.reference = typeof args.reference === "string" ? args.reference.slice(0, 1500) : "";
    entry.evidence = typeof args.evidence === "string" ? args.evidence.slice(0, 4000) : "";
  });
  writeCompatibilityReport(out);
}

function writeCompatibilityReport(out) {
  const session = readMerged(out);
  const entries = session.coverage || [];
  const gaps = entries.filter((entry) => entry.status === "uncovered");
  const compact = (value) => String(value || "").replace(/[\r\n]+/g, " ").trim();
  const name = compact(session.addon?.name) || "CEP migration";
  const lines = [`# ${name} compatibility report`, "", "## Port progress", ""];
  for (const [kind, label] of [["screen", "Screens"], ["action", "Host actions"]]) {
    const matching = entries.filter((entry) => entry.kind === kind);
    const verified = matching.filter((entry) => entry.status === "verified").length;
    const ported = verified + matching.filter((entry) => entry.status === "ported").length;
    lines.push(`- ${label} — ${ported} of ${matching.length} ported, ${verified} verified in Adobe, ${matching.filter((entry) => entry.status === "uncovered").length} uncovered.`);
  }
  lines.push("", "## Uncovered behavior", "");
  if (!gaps.length) lines.push(session.coverageReviewed ? "No limitations have been recorded for the reviewed inventory." : "The source inventory is still under review.");
  for (const item of gaps) {
    lines.push(`### ${compact(item.label)}`, "", `- CEP source — ${compact(item.source)}`,
      `- UXP limitation — ${compact(item.evidence)}`, `- Workaround or impact — ${compact(item.replacement)}`);
    if (item.reference) lines.push(`- [Documentation](${item.reference})`);
    lines.push("");
  }
  lines.push("", "## Validation and evidence", "");
  if (session.hostCheck) lines.push(`- Adobe app check — ${compact(session.hostCheck.evidence)}`);
  if (session.validation) {
    lines.push(`- Load folder — ${compact(session.validation.plugin)}`, `- Checks — ${compact(session.validation.evidence)}`);
    for (const warning of session.validation.warnings) lines.push(`- Build warning — ${compact(warning)}`);
  }
  if (session.docs) lines.push(`- Adobe documentation — ${session.docs.fresh.length} live, ${session.docs.stale.length} cached, ${session.docs.failed.length} unavailable.`);
  for (const entry of entries.filter((item) => item.status === "verified")) {
    lines.push(`- ${compact(entry.label)} — ${compact(entry.evidence)}`);
  }
  if (!session.validation) lines.push("Host validation is in progress.");
  const review = session.asks.find((ask) => ask.id === "review" && ask.scopeSha === coverageSignature(session));
  if (review?.answer === "good" || review?.answer === "accept-limitations") {
    lines.push("", "## User review", "", review.answer === "good" ? "Accepted." : "Accepted with the limitations listed above.");
    if (session.summary) lines.push("", compact(session.summary));
  }
  const report = lines.join("\n") + "\n";
  fs.writeFileSync(path.join(out, "compatibility.md"), report);
  const planPath = file(out, "plan");
  if (session.steps.some((step) => step.id === "scaffold" && step.status === "done") && fs.existsSync(planPath)) {
    const target = read(out, "plan").destination;
    assertSafeDestination(read(out, "scan"), target);
    const reportFile = path.join(target, "COMPATIBILITY.md");
    // Replace via rename so an existing link cannot redirect a write outside the destination.
    const temporary = reportFile + "." + process.pid + ".tmp";
    fs.writeFileSync(temporary, report, { flag: "wx" });
    fs.renameSync(temporary, reportFile);
  }
}

function feedback(out) {
  const session = readMerged(out);
  const previous = session.asks.find((ask) => ask.id === "review");
  if (previous?.status === "pending") return;
  const signature = coverageSignature(session);
  if (["good", "accept-limitations"].includes(previous?.answer) && previous.scopeSha === signature) {
    throw new Error("The current migration was already accepted.");
  }
  const checkStep = session.steps.find((step) => step.id === "check");
  if (checkStep.status !== "done" || (previous && Date.parse(checkStep.endedAt) <= Date.parse(previous.answeredAt))) {
    throw new Error("Run check after the latest fixes before requesting feedback.");
  }
  assertMigrationCoverage(session, session.hostCheck?.status === "verified" ? "verified" : "ported");
  const gaps = session.coverage.filter((entry) => entry.status === "uncovered");
  writeCompatibilityReport(out);
  publishAsk(out, {
    id: "review", title: gaps.length ? "Review migration and limitations" : "Review the migration",
    scope: "coverage", scopeSha: signature, attach: true, round: (previous?.round || 0) + 1,
    prompt: [
      args.changed && `Changes: ${args.changed}.`,
      "Compare both previews at the same panel size. If you can, try the UXP plugin in Adobe and share what you observe.",
      gaps.length && `Review the ${gaps.length} uncovered items in the compatibility report before accepting.`
    ].filter(Boolean).join(" "),
    options: [gaps.length ? option("accept-limitations", "Accept with listed limitations") : option("good", "Accept migration"), { ...option("bugs", "Request changes"), repeat: true, then: "Read the feedback and screenshots. Fix the UXP project, rebuild it, refresh the previews, and re-run check before publishing another review." }]
  });
}
