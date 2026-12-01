import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { playgroundRuntime } from "../.claude/skills/cep-to-uxp/scripts/lib/preview.mjs";

test("preview startup can probe the simulated filesystem without invoking unsupported host APIs", () => {
  const fs = new Proxy({
    lstatSync(file) {
      if (file === "plugin:/asset.txt") return { size: 3 };
      throw new Error("No such file");
    }
  }, {
    get(target, member) {
      return member in target ? target[member] : () => { throw new Error("Unsupported host API"); };
    }
  });
  vm.runInNewContext(playgroundRuntime(""), { window: { __pg: { builtins: { fs } } } });
  assert.equal(fs.existsSync("plugin:/asset.txt"), true);
  assert.equal(fs.existsSync("plugin-data:/settings.json"), false);
});

test("the preview adapter preserves newer Playground filesystem implementations", () => {
  const existsSync = () => true;
  const fs = { existsSync, lstatSync: () => { throw new Error("Unexpected fallback"); } };
  vm.runInNewContext(playgroundRuntime(""), { window: { __pg: { builtins: { fs } } } });
  assert.equal(fs.existsSync, existsSync);
});

test("dashboard filters injected browser errors and displays UXP plugin failures", async (t) => {
  const dashboard = new JSDOM('<body data-token="test"><div id="app"></div></body>', {
    url: "http://localhost/",
    runScripts: "outside-only"
  });
  const { window } = dashboard;
  t.after(() => window.close());
  window.EventSource = window.EventTarget;
  window.fetch = async () => ({
    ok: true,
    json: async () => ({
      serverTime: new Date().toISOString(),
      preview: { views: [{ label: "Panel", uxp: "/preview/uxp/index.html" }] }
    })
  });
  const script = new URL("../.claude/skills/cep-to-uxp/assets/session-dashboard/app.js", import.meta.url);
  window.eval(fs.readFileSync(script, "utf8"));
  await new Promise(setImmediate);
  const frame = window.document.querySelector('[data-side="uxp"] iframe');
  assert.ok(frame);
  const message = "Unhandled promise rejection: Failed to connect to MetaMask";
  const send = (payload) => window.dispatchEvent(new window.MessageEvent("message", {
    source: frame.contentWindow,
    data: { __pg: true, type: "error", payload }
  }));
  const warnings = () => Array.from(window.document.querySelectorAll("[data-runtime-error]"), (item) => item.textContent);
  send({ message, stack: "Error: Failed to connect to MetaMask\n    at connect (chrome-extension://extension/scripts/inpage.js:1:9)" });
  send({ message });
  assert.deepEqual(warnings(), []);

  send({ message, stack: "Error: Failed to connect to MetaMask\n    at startup (http://localhost/preview/uxp/start.js:1:2)" });
  send({ message: "Unhandled promise rejection: plugin startup failed" });
  assert.deepEqual(warnings(), [
    "UXP preview error: " + message,
    "UXP preview error: Unhandled promise rejection: plugin startup failed"
  ]);
});
