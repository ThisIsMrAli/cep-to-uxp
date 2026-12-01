import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { refreshAdobeDocs } from "../.claude/skills/cep-to-uxp/scripts/refresh-docs.mjs";
import { DOC_PAGES, HOST_DOC_PAGES } from "../.claude/skills/cep-to-uxp/scripts/lib/docs.mjs";

test("a refresh saves selected host sources and distinguishes cache fallback and failed pages", async (t) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "cep-docs-"));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const out = path.join(temp, "session");
  const cache = path.join(temp, "cache");
  const fetched = [];
  const progress = [];
  const live = await refreshAdobeDocs({
    out, cache, host: "premierepro",
    fetcher: async (url) => {
      fetched.push(url);
      return new Response(`<main><h1>Adobe UXP</h1><p>Project.getActiveProject ${"Host API reference. ".repeat(20)}</p></main>`);
    },
    onProgress: (entry) => progress.push(entry)
  });
  assert.equal(live.ok, true);
  assert.equal(live.fresh.length, DOC_PAGES.length + HOST_DOC_PAGES.premierepro.length);
  assert.equal(progress.at(-1).done, live.fresh.length);
  assert.ok(fetched.includes(HOST_DOC_PAGES.premierepro[0].url));
  assert.ok(!fetched.includes(HOST_DOC_PAGES.PS[0].url));
  const offline = async () => { throw new Error("Offline"); };
  const stored = await refreshAdobeDocs({ out, cache, host: "premierepro", fetcher: offline });
  assert.equal(stored.ok, true);
  assert.equal(stored.stale.length, live.fresh.length);
  assert.match(fs.readFileSync(path.join(out, "premiere-api.txt"), "utf8"), /getActiveProject/);
  const missing = await refreshAdobeDocs({ out, cache, host: "PS", fetcher: offline });
  assert.equal(missing.ok, false);
  assert.ok(missing.failed.includes("photoshop-api"));
  assert.ok(!fs.existsSync(path.join(out, "photoshop-api.txt")));
});
