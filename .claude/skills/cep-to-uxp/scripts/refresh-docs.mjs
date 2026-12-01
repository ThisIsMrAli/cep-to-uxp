import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "./lib/args.mjs";
import { DOC_PAGES, HOST_DOC_PAGES, extractDocFacts, mergeDocFacts } from "./lib/docs.mjs";
import { SUPPORTED_APPS } from "./lib/hosts.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const liveDir = path.join(root, "references", "live");

function htmlToText(html) {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/\s*(?:h[1-6]|p|li|pre|tr|div)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&(?:#39|apos);/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n(?: *\n)+ */g, "\n")
    .trim()
    .slice(0, 250000);
}

function atomicFile(file, content) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readCache(directory, id, url) {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(directory, id + ".json"), "utf8"));
    return saved.url === url && typeof saved.text === "string" && saved.text.trim() ? saved : null;
  } catch {
    return null;
  }
}

export async function refreshAdobeDocs({ out = liveDir, cache = out, host = "", fetcher = fetch, onProgress = () => {} } = {}) {
  if (host && !HOST_DOC_PAGES[host]) throw new Error(`No Adobe documentation source for ${host}.`);
  const sources = [...DOC_PAGES, ...(HOST_DOC_PAGES[host] || [])];
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  let done = 0;

  const pages = await Promise.all(sources.map(async ({ id, url, required, marker }) => {
    let document;
    let error = "";
    let freshness = "fresh";
    try {
      const response = await fetcher(url, {
        headers: { accept: "text/html" },
        signal: AbortSignal.timeout(18000)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (response.url && new URL(response.url).hostname !== "developer.adobe.com") {
        throw new Error("Unexpected redirect away from Adobe Developer.");
      }
      const text = htmlToText(await response.text());
      if (text.length < 200 || (marker && !marker.test(text))) throw new Error("Expected Adobe documentation content was missing.");
      document = { url, text, fetchedAt: new Date().toISOString() };
      atomicFile(path.join(cache, id + ".json"), JSON.stringify(document));
    } catch (failure) {
      error = failure.cause?.code ? `${failure.message} (${failure.cause.code})` : failure.message;
      document = readCache(cache, id, url);
      freshness = document ? "stale" : "failed";
    }

    if (document) atomicFile(path.join(out, id + ".txt"), document.text + "\n");
    else fs.rmSync(path.join(out, id + ".txt"), { force: true });

    const facts = document ? extractDocFacts(document.text) : null;
    if (facts && id !== "manifest") facts.apps = [];
    onProgress({ id, freshness, done: ++done, total: sources.length });
    return {
      id, url, ok: Boolean(document), freshness, required: Boolean(required || id === "manifest"),
      fetchedAt: document?.fetchedAt || "", error, facts
    };
  }));

  const merged = mergeDocFacts(pages);
  const freshManifest = pages.find((page) => page.id === "manifest" && page.freshness === "fresh");
  const summary = {
    host,
    fetchedAt: new Date().toISOString(),
    ok: pages.every((page) => !page.required || page.ok),
    pages: pages.map(({ facts, ...page }) => page),
    ...merged,
    appsMissingFromSkill: (freshManifest?.facts?.apps || []).filter((app) => !SUPPORTED_APPS.includes(app))
  };
  for (const freshness of ["fresh", "stale", "failed"]) {
    summary[freshness] = pages.filter((page) => page.freshness === freshness).map((page) => page.id);
  }
  atomicFile(path.join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  try {
    const summary = await refreshAdobeDocs({ out: args.out, cache: args.cache, host: args.host });
    process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    if (!summary.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
