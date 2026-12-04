import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { convertCep } from "../.claude/skills/cep-to-uxp/scripts/lib/convert.mjs";
import { scanCep } from "../.claude/skills/cep-to-uxp/scripts/lib/scan.mjs";
import { previewResponse, previewState } from "../.claude/skills/cep-to-uxp/scripts/lib/preview.mjs";
import { answerFields, appendAnswerLine, readMerged } from "../.claude/skills/cep-to-uxp/scripts/runtime/lib/session.mjs";

const cli = fileURLToPath(new URL("../.claude/skills/cep-to-uxp/scripts/skill.mjs", import.meta.url));
const fixture = new URL("../fixtures/static-html/", import.meta.url);

function temp(t) {
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cep-guided-test-")));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

test("guided migration guards the full CEP repository and resumes its confirmed plan", (t) => {
  const folder = temp(t);
  const cep = path.join(folder, "legacy");
  const built = path.join(cep, "dist", "cep");
  fs.cpSync(fixture, built, { recursive: true });
  fs.mkdirSync(path.join(cep, "src"));
  fs.writeFileSync(path.join(cep, "src", "app.js"), "console.log('editable');");
  const original = fs.readFileSync(path.join(built, "index.html"), "utf8");
  const scan = scanCep(cep);
  assert.equal(scan.input, built);
  assert.equal(scan.layers.projectRoot, cep);
  assert.equal(scan.layers.layout, "source-and-build");

  const alias = path.join(folder, "cep-alias");
  fs.symlinkSync(cep, alias, "dir");
  assert.throws(() => convertCep({ input: built, out: path.join(alias, "src"), ui: "native", force: true }), /outside the entire CEP/);

  const env = { ...process.env, CEP_TO_UXP_STATE_DIR: path.join(folder, "state") };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env }));
  const started = run("start", "--input", cep, "--mode", "chat");
  assert.equal(started.ask, "host");
  const answer = (id, value) => run("session", "answer", "--id", id, "--value", value);
  answer("host", "PS");
  answer("ui", "native");
  assert.equal(run("session", "next").ask, "runtime");
  answer("runtime", "no-webview");
  answer("design", "preserve");
  answer("destination", path.join(alias, "new"));
  assert.equal(run("plan").ask, "destination");
  const dest = path.join(folder, "new", "plugin with spaces");
  answer("destination", dest);
  assert.equal(run("plan").ask, "confirm");
  const confirm = run("session", "ask", "--id", "confirm");
  assert.match(confirm.question.prompt, /plugin with spaces/);
  answer("confirm", "build");
  assert.equal(run("session", "next").action, "docs");
  run("session", "step", "--id", "docs", "--status", "skipped");
  assert.equal(run("scaffold").action, "port");
  assert.equal(fs.readFileSync(path.join(built, "index.html"), "utf8"), original);
  assert.ok(fs.existsSync(path.join(dest, "manifest.json")));

  const view = previewState(started.out).views[0];
  assert.match(view.cep, /\/cep\/index.html$/);
  assert.match(previewResponse(started.out, view.cep).bytes.toString(), /Hello from CEP/);
  fs.writeFileSync(path.join(built, ".env"), "PRIVATE");
  assert.equal(previewResponse(started.out, view.cep.replace("index.html", ".env")), null);
  fs.symlinkSync(path.join(built, "index.html"), path.join(built, "alias.html"));
  assert.equal(previewResponse(started.out, view.cep.replace("index.html", "alias.html")), null);

  for (const item of readMerged(started.out).coverage) run("coverage", "--id", item.id, "--status", "ported");
  run("coverage", "--review-inventory", "--evidence", "Reviewed the static panel and available actions.");
  run("session", "step", "--id", "port", "--status", "done");
  run("session", "step", "--id", "compare", "--status", "done");
  assert.equal(run("session", "next").action, "offer-adobe-check");
  assert.throws(() => run("check", "--evidence", "Built plugin"), /Resolve the optional Adobe app check/);
  assert.equal(run("adobe-check", "--capability", "unavailable").action, "check");
  assert.equal(run("check", "--evidence", "Static validation only. Photoshop unverified.").action, "try");
  run("feedback");
  answer("review", "good");
  run("session", "done", "--summary", "Static panel migrated.");
  assert.match(fs.readFileSync(path.join(dest, "COMPATIBILITY.md"), "utf8"), /Step unavailable in your agent/);
  assert.equal(run("session", "next").action, "finished");
});

test("a dashboard answer is recoverable when its server has stopped", (t) => {
  const folder = temp(t);
  const env = { ...process.env, CEP_TO_UXP_STATE_DIR: path.join(folder, "state") };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env }));
  const { out } = run("start", "--input", fileURLToPath(fixture), "--mode", "chat");
  run("session", "ask", "--id", "host");
  const ask = readMerged(out).asks.find(({ id }) => id === "host");
  appendAnswerLine(out, answerFields(ask, "PS", "dashboard"));
  assert.equal(run("session", "next").ask, "host");
  assert.equal(run("session", "wait", "--id", "host", "--timeout", "1").value, "PS");
  assert.ok(readMerged(out).asks.find(({ id }) => id === "host").deliveredAt);
  assert.equal(run("session", "next").ask, "ui");
});

test("plain TypeScript and React get source-specific recommendations without preselecting the runtime", (t) => {
  const folder = temp(t);
  const env = { ...process.env, CEP_TO_UXP_STATE_DIR: path.join(folder, "state") };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env }));
  for (const [fixtureName, choice] of [["typescript-panel", "native-ts"], ["react-panel", "bolt-react"]]) {
    const input = fileURLToPath(new URL(`../fixtures/${fixtureName}`, import.meta.url));
    const { out } = run("start", "--input", input, "--mode", "chat");
    const questions = JSON.parse(fs.readFileSync(path.join(out, "questions.json"), "utf8"));
    const framework = questions.find(({ id }) => id === "ui");
    assert.equal(framework.options.length, 5);
    assert.deepEqual(framework.options.filter(({ label }) => label.endsWith("(Recommended)")).map(({ id }) => id), [choice]);
    const runtime = questions.find(({ id }) => id === "runtime");
    assert.deepEqual(runtime.options.map(({ id }) => id), ["no-webview", "webview"]);
    assert.match(runtime.options[0].label, /Recommended/);
    assert.equal(readMerged(out).asks.length, 0);
  }
});

test("native TypeScript conversion emits a framework-free build entry and keeps its own native host", (t) => {
  const folder = temp(t);
  const input = fileURLToPath(new URL("../fixtures/typescript-panel/", import.meta.url));
  const out = path.join(folder, "typescript");
  const result = convertCep({ input, out, ui: "native-ts", design: "preserve", host: "ID" });
  assert.equal(result.report.strategy, "native");
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
  assert.equal(manifest.host.app, "ID");
  assert.equal(manifest.requiredPermissions?.webview, undefined);
  const project = JSON.parse(fs.readFileSync(path.join(out, "package.json"), "utf8"));
  assert.match(project.scripts.build, /esbuild uxp-src\/panel\.ts/);
  assert.match(project.scripts.build, /--external:indesign/);
  assert.match(fs.readFileSync(path.join(out, manifest.main), "utf8"), /script src="\.\/uxp-panel\.js"/);
  const guide = fs.readFileSync(path.join(out, "MIGRATION.md"), "utf8");
  assert.match(guide, /native UXP HTML and TypeScript.*uxp-src\/panel\.ts/);
  assert.doesNotMatch(guide, /keeps running in a WebView|URL literals were copied into WebView/);
  assert.ok(!fs.existsSync(path.join(out, "webview")));
});

test("coverage distinguishes unfinished work from documented incompatibilities", (t) => {
  const folder = temp(t);
  const env = { ...process.env, CEP_TO_UXP_STATE_DIR: path.join(folder, "state") };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }));
  const { out } = run("start", "--input", fileURLToPath(fixture), "--mode", "chat");
  assert.throws(() => run("session", "step", "--id", "port", "--status", "done"), /complete source inventory/);
  run("coverage", "--id", "panel-1", "--status", "ported");
  run("coverage", "--id", "dialog", "--kind", "screen", "--label", "Settings dialog", "--status", "pending");
  run("coverage", "--review-inventory", "--evidence", "Checked the panel and Settings dialog in the source.");
  assert.throws(() => run("session", "step", "--id", "port", "--status", "done"), /Settings dialog/);
  assert.throws(() => run("coverage", "--id", "dialog", "--status", "uncovered", "--evidence", "Native DOM gap"), /--replacement/);
  run("coverage", "--id", "dialog", "--status", "uncovered", "--source", "src/dialog.js:40",
    "--evidence", "Uses a CEP-only modal callback.", "--replacement", "Use the Adobe panel menu until this callback is redesigned.");
  assert.equal(run("session", "step", "--id", "port", "--status", "done").step.status, "done");
  const report = fs.readFileSync(path.join(out, "compatibility.md"), "utf8");
  assert.match(report, /Settings dialog/);
  assert.match(report, /CEP-only modal callback/);
  assert.match(report, /src\/dialog\.js:40/);
  assert.match(report, /Use the Adobe panel menu/);
  assert.throws(() => run("session", "done"), /need to be verified/);
});

test("a new migration asks for dashboard or chat before any migration questions", (t) => {
  const folder = temp(t);
  const env = { ...process.env, CEP_TO_UXP_STATE_DIR: path.join(folder, "state") };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env }));
  const started = run("start", "--input", fileURLToPath(fixture));
  assert.equal(started.action, "ask-mode");
  assert.match(started.say, /Call AskQuestion/);
  assert.match(started.say, /request_user_input_async/);
  assert.deepEqual(started.question.options.map(({ id }) => id), ["dashboard", "chat"]);
  assert.equal(run("session", "next").action, "ask-mode");
  run("session", "mode", "--set", "dashboard");
  assert.equal(run("session", "next").action, "start-dashboard");
  run("session", "mode", "--set", "chat");
  assert.equal(run("session", "next").ask, "host");
  const host = run("session", "ask", "--id", "host");
  assert.match(host.next, /Call AskQuestion/);
  assert.equal(host.question.options[0].id, "PS");
  const pending = run("session", "next");
  assert.equal(pending.action, "ask-in-chat");
  assert.match(pending.command, /session ask --id host/);
  assert.equal(run("session", "ask", "--id", "host").question.prompt, host.question.prompt);
  assert.equal(run("start", "--input", fileURLToPath(fixture), "--mode", "dashboard").action, "start-dashboard");
});

test("Adobe desktop checking is opt-in and unavailable agents can proceed", (t) => {
  const folder = temp(t);
  const env = { ...process.env, CEP_TO_UXP_STATE_DIR: path.join(folder, "state") };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }));
  for (const sample of ["static-html", "typescript-panel"]) {
    for (const route of ["automatic", "manual", "unavailable"]) {
      run("start", "--input", fileURLToPath(new URL(`../fixtures/${sample}/`, import.meta.url)), "--mode", "chat");
      run("session", "step", "--id", "compare", "--status", "done");
      assert.throws(() => run("adobe-check", "--result", "verified", "--evidence", "Test"), /Get the user’s approval/);
      if (route === "unavailable") {
        run("adobe-check", "--capability", "unavailable");
        const { out, steps, pending } = run("session", "show");
        assert.ok(steps.includes("adobe-check:skipped"));
        assert.deepEqual(pending, []);
        assert.match(readMerged(out).hostCheck.evidence, /Step unavailable in your agent/);
        continue;
      }
      const { out } = run("adobe-check", "--capability", "available", "--agent", "Codex");
      assert.throws(() => run("adobe-check", "--progress", "waiting", "--task", "Open UXP Developer Tools"), /active Adobe check/);
      const ask = run("session", "ask", "--id", "adobe-automation");
      assert.match(ask.question.prompt, /return to the original chat in Codex/i);
      assert.match(ask.question.prompt, /each permission prompt separately/);
      if (sample === "static-html") run("session", "answer", "--id", "adobe-automation", "--value", route);
      else {
        const published = readMerged(out).asks.find(({ id }) => id === "adobe-automation");
        appendAnswerLine(out, answerFields(published, route, "dashboard"));
        assert.equal(run("session", "next").action, "wait");
        assert.equal(run("session", "wait", "--id", "adobe-automation", "--timeout", "1").value, route);
      }
      const session = readMerged(out);
      if (route === "manual") assert.equal(session.hostCheck.status, "manual");
      else {
        assert.equal(session.steps.find(({ id }) => id === "adobe-check").status, "running");
        const step = () => readMerged(out).steps.find(({ id }) => id === "adobe-check");
        run("adobe-check", "--progress", "waiting", "--task", "Open UXP Developer Tools");
        assert.equal(step().status, "waiting");
        assert.match(step().detail, /Open UXP Developer Tools.*Codex or macOS/);
        run("adobe-check", "--progress", "running", "--task", "Loading the plugin");
        assert.equal(step().status, "running");
        assert.equal(step().detail, "Loading the plugin");
        run("adobe-check", "--progress", "waiting", "--task", "Open Premiere Pro");
        assert.match(step().detail, /Open Premiere Pro/);
        run("adobe-check", "--result", "blocked", "--evidence", "Developer Tools approval denied.");
        assert.equal(readMerged(out).hostCheck.status, "blocked");
        assert.equal(step().status, "skipped");
        assert.throws(() => run("adobe-check", "--progress", "running", "--task", "Retry"), /active Adobe check/);
      }
    }
  }
});
