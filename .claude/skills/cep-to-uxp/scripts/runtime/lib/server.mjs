import { chooseFolder } from "./folders.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { ATTACH_LIMITS, answerFields, appendAnswerLine, files, matchOption, now, readMerged, readReport, readSession, saveFeedbackImages } from "./session.mjs";

import { previewResponse, previewState } from "../../lib/preview.mjs";

const MAX_BODY = 64 * 1024;
// Only a question that takes screenshots may send a larger body: six images of up to 5 MB, as base64.
const MAX_ATTACH_BODY = Math.ceil(ATTACH_LIMITS.images * ATTACH_LIMITS.imageBytes * 1.4) + 64 * 1024;
const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
const ASSET_TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** Serve one migration dashboard on loopback. Only the token and same-origin POST can submit an answer. */
export function createDashboardServer({ out, assets, token = crypto.randomBytes(18).toString("base64url"), idleMs = 45 * 60 * 1000, onIdle = () => {} }) {
  const waiters = new Set();
  const streams = new Set();
  let signature = "";
  let lastActivity = Date.now();
  let lastPollAt = 0;
  let choosingFolder = false;
  let port = 0;

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => send(res, 500, { error: error.message }));
  });

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    if (!hostAllowed(req.headers.host)) return send(res, 421, { error: "Wrong host. Use the link the agent printed." });
    if (!originAllowed(req)) return send(res, 403, { error: "Cross-site request refused." });
    if (req.method === "GET" && url.pathname.startsWith("/preview/")) {
      const result = previewResponse(out, url.pathname);
      if (!result) return send(res, 404, { error: "Preview asset unavailable." });
      const source = `http://${req.headers.host}${url.pathname.split("/").slice(0, 4).join("/")}/`;
      const webviewData = result.playgroundWebview ? " data:" : "";
      res.writeHead(200, {
        ...headers(result.type + (/^text\//.test(result.type) ? "; charset=utf-8" : "")),
        "access-control-allow-origin": "null",
        "content-security-policy": `sandbox allow-scripts; default-src 'none'; script-src ${source}${webviewData} 'unsafe-inline' 'unsafe-eval'; style-src ${source}${webviewData} 'unsafe-inline'; img-src ${source} data: blob:; font-src ${source} data:; media-src ${source} data: blob:; connect-src ${source}${webviewData}; frame-src ${source}; base-uri ${source}; form-action 'none'${result.nested || url.pathname.includes("/cep/") ? "" : "; frame-ancestors 'self'"}`
      });
      return res.end(result.bytes);
    }
    if (!tokenOk(req, url)) return deny(res, req, url);

    if (req.method === "GET" && url.pathname === "/") return page(res);
    if (req.method === "GET" && (url.pathname === "/app.css" || url.pathname === "/app.js" || url.pathname === "/theme.js")) return asset(res, url.pathname.slice(1));
    if (req.method === "GET" && url.pathname === "/api/ping") return send(res, 200, { ok: true, pid: process.pid });
    if (req.method === "POST" && url.pathname === "/api/choose-folder") {
      const ask = readMerged(out)?.asks.find((item) => item.id === "destination" && item.status === "pending");
      if (!ask || ask.nonce !== url.searchParams.get("nonce")) return send(res, 409, { error: "The destination question is no longer open." });
      if (choosingFolder) return send(res, 409, { error: "The folder picker is already open." });
      choosingFolder = true;
      noteActivity();
      try {
        return send(res, 200, { path: await chooseFolder() });
      } catch (error) {
        return send(res, 503, { error: error.message });
      } finally {
        choosingFolder = false;
        noteActivity();
      }
    }
    if (req.method === "GET" && url.pathname === "/api/state") return send(res, 200, snapshot());
    if (req.method === "GET" && url.pathname === "/api/events") return events(req, res);
    if (req.method === "GET" && url.pathname === "/api/wait") return wait(req, res, url);
    if (req.method === "GET" && url.pathname.startsWith("/files/")) return file(res, decodePath(url.pathname.slice(7)));
    if (req.method === "POST" && url.pathname === "/api/answer") {
      noteActivity();
      return answer(req, res);
    }
    return send(res, 404, { error: "Not found." });
  }

  function hostAllowed(host) {
    if (!host || !port) return false;
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  }

  function originAllowed(req) {
    const origin = req.headers.origin;
    if (!origin) return req.method !== "POST";
    if (origin === "null" && req.method === "GET" && req.url.startsWith("/preview/")) return true;
    return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
  }

  function tokenOk(req, url) {
    const header = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const given = header || url.searchParams.get("t") || "";
    const a = Buffer.from(given);
    const b = Buffer.from(token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  function deny(res, req, url) {
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(401, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end("<!doctype html><meta charset=utf-8><title>Session dashboard</title><body style=\"font:16px system-ui;margin:3rem\"><h1>Open the link from the agent</h1><p>This page needs the private link the agent printed when it started the dashboard.</p>");
      return;
    }
    send(res, 401, { error: "Missing or wrong token." });
  }

  function page(res) {
    const html = fs.readFileSync(path.join(assets, "index.html"), "utf8").replaceAll("%%TOKEN%%", token);
    res.writeHead(200, headers("text/html; charset=utf-8"));
    res.end(html);
  }

  function asset(res, name) {
    const full = path.join(assets, name);
    res.writeHead(200, headers(ASSET_TYPES[path.extname(name)]));
    res.end(fs.readFileSync(full));
  }

  function snapshot() {
    const merged = readMerged(out) || null;
    const report = readReport(out) || {};
    return {
      serverTime: now(),
      rev: merged?.rev ?? 0,
      // Is anyone listening for the user's answer? An open long poll is the proof.
      agent: { waiting: waiters.size, lastPollAt: lastPollAt ? new Date(lastPollAt).toISOString() : "", seenAt: merged?.agentSeenAt || "" },
      session: merged,
      preview: previewState(out),
      report: {
        addon: report.addon || "",
        docsSha: report.docsSha || "",
        fetchedAt: report.fetchedAt || "",
        skipped: (report.skipped || []).length,
        views: (report.views || []).map((view) => ({ kind: view.kind, name: view.name, file: view.file, line: view.line })),
        findings: (report.findings || []).map((finding) => ({
          id: finding.id,
          severity: finding.source?.kind === "review-pattern" ? "pattern" : finding.severity,
          file: finding.file,
          line: finding.line,
          message: finding.message,
          suggestion: finding.suggestion,
          url: finding.source?.url || "",
          origin: finding.source?.kind || ""
        }))
      }
    };
  }

  function events(req, res) {
    res.writeHead(200, { ...headers("text/event-stream"), connection: "keep-alive" });
    res.write("retry: 2000\n\n");
    res.write(`event: state\ndata: ${JSON.stringify({ rev: readSession(out)?.rev ?? 0 })}\n\n`);
    streams.add(res);
    req.on("close", () => streams.delete(res));
  }

  function broadcast() {
    const rev = readSession(out)?.rev ?? 0;
    for (const stream of streams) stream.write(`event: state\ndata: ${JSON.stringify({ rev })}\n\n`);
  }

  async function answer(req, res) {
    if (!/^application\/json/i.test(req.headers["content-type"] || "")) return send(res, 415, { error: "Send JSON." });
    let body;
    const roomy = readMerged(out)?.asks.some((item) => item.attach && item.status === "pending");
    try {
      body = JSON.parse(await readBody(req, roomy ? MAX_ATTACH_BODY : MAX_BODY));
    } catch (error) {
      return send(res, /too large/i.test(error.message) ? 413 : 400, { error: /too large/i.test(error.message) ? "That is too large to send. Use fewer or smaller screenshots." : "That body is not JSON." });
    }
    const session = readMerged(out);
    const ask = session?.asks.find((item) => item.id === body.id && item.nonce === body.nonce && item.status === "pending");
    if (!ask) return send(res, 409, { error: "That question is not waiting for an answer." });
    if (ask.input === "text") {
      const value = String(body.value || "").trim();
      if (!value || value.length > (ask.maxLength || 500)) return send(res, 400, { error: "Enter the text for this question." });
      appendAnswerLine(out, answerFields(ask, value, "dashboard"));
      wake();
      return send(res, 200, { ok: true });
    }
    const option = matchOption(ask, body.value);
    if (!option) return send(res, 400, { error: "That is not one of the choices." });
    if (ask.attach) {
      const text = String(body.text || "").trim();
      if (text.length > ATTACH_LIMITS.text) return send(res, 400, { error: `Keep the text under ${ATTACH_LIMITS.text} characters.` });
      const given = Array.isArray(body.images) ? body.images : [];
      if (given.length > ATTACH_LIMITS.images) return send(res, 400, { error: `Add at most ${ATTACH_LIMITS.images} screenshots.` });
      if (option.repeat && !text && !given.length) return send(res, 400, { error: "Say what is wrong in words, or add a screenshot." });
      let saved = [];
      try {
        const buffers = given.map((item) => Buffer.from(String(item?.data || "").replace(/^data:[^,]*,/, ""), "base64"));
        saved = saveFeedbackImages(out, ask, buffers);
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
      appendAnswerLine(out, answerFields(ask, option.id, "dashboard", { ...(text ? { text } : {}), ...(saved.length ? { images: saved } : {}) }));
      wake();
      return send(res, 200, { ok: true, images: saved.length });
    }
    appendAnswerLine(out, answerFields(ask, option.id, "dashboard"));
    wake();
    return send(res, 200, { ok: true });
  }

  /** Long poll. The agent's `wait` command calls this and gets an answer or a quiet "still pending". */
  function wait(req, res, url) {
    noteActivity();
    lastPollAt = Date.now();
    const id = url.searchParams.get("id");
    const seconds = Math.min(Math.max(Number(url.searchParams.get("timeout")) || 25, 1), 110);
    const started = Date.now();
    const check = () => {
      const session = readMerged(out);
      const ask = session?.asks.find((item) => item.id === id);
      if (!ask) return { status: "missing", id };
      if (ask.status === "answered") {
        return {
          status: "answered", id, value: ask.answer, label: ask.answerLabel, via: ask.via,
          ...(ask.answerText ? { text: ask.answerText } : {}),
          ...(ask.answerImages?.length ? { images: ask.answerImages } : {})
        };
      }
      return null;
    };
    const first = check();
    if (first) return send(res, 200, first);
    const waiter = {
      poke() {
        const result = check();
        if (result) done(result);
      }
    };
    const timer = setTimeout(() => done({ status: "pending", id, waitedSeconds: Math.round((Date.now() - started) / 1000) }), seconds * 1000);
    function done(result) {
      clearTimeout(timer);
      waiters.delete(waiter);
      if (!res.writableEnded) send(res, 200, result);
    }
    waiters.add(waiter);
    req.on("close", () => {
      clearTimeout(timer);
      waiters.delete(waiter);
    });
  }

  function wake() {
    for (const waiter of waiters) waiter.poke();
    broadcast();
  }

  function file(res, relative) {
    if (relative === null) return send(res, 400, { error: "Bad path." });
    const allowed = ["report.md", "compatibility.md"].includes(relative) || /^shots\/[a-zA-Z0-9._-]+\.(png|jpe?g|webp)$/i.test(relative);
    if (!allowed) return send(res, 404, { error: "Not found." });
    const full = path.resolve(out, relative);
    if (!full.startsWith(path.resolve(out) + path.sep)) return send(res, 404, { error: "Not found." });
    let data;
    try {
      data = fs.readFileSync(full);
    } catch {
      return send(res, 404, { error: "Not found." });
    }
    const type = relative.endsWith(".md") ? "text/plain; charset=utf-8" : IMAGE_TYPES[path.extname(relative).toLowerCase()];
    res.writeHead(200, headers(type));
    res.end(data);
  }

  function noteActivity() {
    lastActivity = Date.now();
  }

  function sign() {
    return [files.session(out), files.answers(out), files.report(out), path.join(out, "previews.json")]
      .map((file) => {
        try {
          const stat = fs.statSync(file);
          return `${stat.mtimeMs}:${stat.size}`;
        } catch {
          return "-";
        }
      })
      .join("|");
  }

  let ticks = 0;
  const poll = setInterval(() => {
    const next = sign();
    if (next !== signature) {
      signature = next;
      noteActivity();
      wake();
    }
    ticks += 1;
    if (ticks % 35 === 0) for (const stream of streams) stream.write(": keep-alive\n\n");
    if (Date.now() - lastActivity > idleMs) onIdle();
  }, 400);
  poll.unref();

  return {
    server,
    token,
    listen(wantedPort = 0) {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(wantedPort, "127.0.0.1", () => {
          port = server.address().port;
          signature = sign();
          resolve({ port, token, url: `http://127.0.0.1:${port}/?t=${token}` });
        });
      });
    },
    close() {
      clearInterval(poll);
      for (const stream of streams) stream.end();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      });
    }
  };
}

function headers(type) {
  return {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": CSP
  };
}

function send(res, status, body) {
  if (res.headersSent) return;
  res.writeHead(status, headers("application/json; charset=utf-8"));
  res.end(JSON.stringify(body));
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let refused = false;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        // Keep reading and drop it, so the 413 reaches the page. A client that never stops is cut off.
        if (!refused) {
          refused = true;
          reject(new Error("Body too large."));
        }
        if (size > limit * 4) req.destroy();
        return;
      }
      if (!refused) chunks.push(chunk);
    });
    req.on("end", () => {
      if (!refused) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function decodePath(value) {
  try {
    const decoded = decodeURIComponent(value);
    if (decoded.includes("\0") || decoded.includes("\\") || decoded.split("/").includes("..")) return null;
    return decoded;
  } catch {
    return null;
  }
}
