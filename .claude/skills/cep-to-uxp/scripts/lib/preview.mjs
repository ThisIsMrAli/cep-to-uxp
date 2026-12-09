import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const textTypes = {
  ".html": "text/html", ".htm": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".cjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml",
  ".txt": "text/plain", ".ts": "text/plain", ".tsx": "text/plain", ".jsx": "text/plain"
};
const binaryTypes = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
  ".webp": "image/webp", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
  ".ttf": "font/ttf", ".mp4": "video/mp4", ".mp3": "audio/mpeg"
};
const skipped = new Set(["node_modules", "migration", "legacy-extendscript", "CSXS", "csxs"]);
const maxFileSize = 24 * 1024 * 1024;

// Compatibility gaps in the Playground runtime belong here so a newer
// checkout can supply the behavior directly without changing plugin builds.
export function playgroundRuntime(runtime) {
  return `${runtime}
;(function () {
  var filesystem = window.__pg?.builtins?.fs;
  if (!filesystem || "existsSync" in filesystem || !("lstatSync" in filesystem)) return;
  filesystem.existsSync = function (file) {
    try {
      filesystem.lstatSync(file);
      return true;
    } catch {
      return false;
    }
  };
})();`;
}

export function previewMetadata(out) {
  try {
    return JSON.parse(fs.readFileSync(path.join(out, "previews.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function json(out, name) {
  return JSON.parse(fs.readFileSync(path.join(out, name + ".json"), "utf8"));
}

function inside(root, relative) {
  if (!relative || path.isAbsolute(relative) || relative.includes("\\") ||
      relative.split("/").some((part) => !part || part.startsWith(".") || skipped.has(part))) return null;
  const file = path.join(root, relative);
  try {
    const resolved = fs.realpathSync(file);
    if (resolved !== file || !resolved.startsWith(root + path.sep)) return null;
    const stat = fs.statSync(file);
    return stat.isFile() && stat.size <= maxFileSize ? file : null;
  } catch {
    return null;
  }
}

function listFiles(root, dir = root, files = {}) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || skipped.has(entry.name)) continue;
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listFiles(root, absolute, files);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!(ext in textTypes || ext in binaryTypes) || fs.statSync(absolute).size > maxFileSize) continue;
      files[path.relative(root, absolute).split(path.sep).join("/")] = binaryTypes[ext]
        ? `data:${binaryTypes[ext]};base64,${fs.readFileSync(absolute).toString("base64")}`
        : fs.readFileSync(absolute, "utf8");
    }
  }
  return files;
}

// Playground handles the UXP shell. Desktop UXP's webview element has no rendering in
// a regular browser, so preview its local page with a nested opaque iframe.
function webviewPreview(html, prefix) {
  const boot = `(() => {
    const prefix = ${JSON.stringify(prefix)};
    const create = document.createElement.bind(document);
    const install = (element) => {
      const frame = create("iframe");
      frame.setAttribute("sandbox", "allow-scripts");
      frame.setAttribute("title", "Plugin WebView preview");
      frame.style.cssText = "width:100%;height:100%;min-height:0;flex:1;border:0";
      const load = () => {
        const source = element.getAttribute("src") || "";
        if (!/^plugin:\\/{1,3}webview\\//.test(source)) return;
        const relative = source.replace(/^plugin:\\/{1,3}/, "");
        if (relative.split("/").some(part => !part || part.startsWith("."))) return;
        frame.src = prefix + relative.split("/").map(encodeURIComponent).join("/");
      };
      element.style.cssText = "display:flex;flex:1;min-height:0;width:100%;height:100%";
      element.appendChild(frame);
      element.postMessage = (message) => frame.contentWindow?.postMessage(message, "*");
      frame.addEventListener("load", () => element.dispatchEvent(new Event("loadstop")));
      new MutationObserver(load).observe(element, {attributes:true, attributeFilter:["src"]});
      load();
      return element;
    };
    document.createElement = function(tag, options) {
      const element = create(tag, options);
      return String(tag).toLowerCase() === "webview" ? install(element) : element;
    };
    document.querySelectorAll("webview").forEach(install);
  })();`;
  return html.replace(/<body[^>]*>[\s\S]*?(?=<script[^>]*data-pg-(?:src|inline)|<\/body>)/i,
    (body) => `${body}<script>${boot}</script>\n`);
}

function linkedPage(html, file, available, route, parser) {
  const doc = parser.parseFromString(html, "text/html");
  for (const link of doc.querySelectorAll("a[href]")) {
    const href = link.getAttribute("href") || "";
    if (!href || href.startsWith("#") || href.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
    const url = new URL(href, `https://plugin.invalid/${file.split("/").map(encodeURIComponent).join("/")}`);
    let relative;
    try { relative = decodeURIComponent(url.pathname.slice(1)); } catch { continue; }
    const target = available.get(relative);
    if (target) link.setAttribute("href", route(target) + url.search + url.hash);
  }
  return "<!doctype html>\n" + doc.documentElement.outerHTML;
}

export async function preparePreview({ out, manifestRoot, playground, theme }) {
  const previous = previewMetadata(out);
  const checkout = playground || previous?.playground || process.env.CEP_TO_UXP_PLAYGROUND;
  if (typeof checkout !== "string") throw new Error("Pass --playground with the UXP Playground checkout, or set CEP_TO_UXP_PLAYGROUND.");
  const root = fs.realpathSync(checkout);
  const load = createRequire(path.join(root, "package.json"));
  if (load("./package.json").name !== "uxp-playground") throw new Error("Select a UXP Playground checkout.");
  const { rolldown } = await import(pathToFileURL(load.resolve("rolldown")));
  const { JSDOM } = load("jsdom");
  const inputs = [
    "src/core/buildPreview.ts", "src/runtime/runtime.js", "src/runtime/panel.css",
    "src/runtime/shim.css", "src/generated/react-bundle.js", "src/generated/ps-api.json"
  ];
  for (const input of inputs) {
    if (!fs.existsSync(path.join(root, input))) throw new Error(`Playground is missing ${input}. Run npm ci and npm run vendor in that checkout.`);
  }
  // Playground imports its WebView bootstrap as text through Vite's ?raw convention.
  const bundle = await rolldown({
    input: path.join(root, inputs[0]),
    platform: "node",
    plugins: [{
      name: "playground-raw",
      resolveId(source, importer) {
        if (importer && source.startsWith(".") && source.endsWith("?raw")) {
          return path.resolve(path.dirname(importer), source);
        }
      },
      load(id) {
        if (id.endsWith("?raw")) {
          return `export default ${JSON.stringify(fs.readFileSync(id.slice(0, -4), "utf8"))};`;
        }
      }
    }]
  });
  const id = crypto.randomBytes(20).toString("hex");
  const staging = fs.mkdtempSync(path.join(out, ".preview-"));
  try {
    const adapter = path.join(staging, "playground.mjs");
    try {
      await bundle.write({ file: adapter, format: "esm" });
    } finally {
      await bundle.close();
    }
    const { buildPreview } = await import(pathToFileURL(adapter));
    const dom = new JSDOM();
    globalThis.DOMParser = dom.window.DOMParser;
    const contents = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
    const assets = {
      runtime: playgroundRuntime(contents(inputs[1])), panelCss: contents(inputs[2]), shimCss: contents(inputs[3]),
      vendor: contents(inputs[4]), psApi: JSON.parse(contents(inputs[5]))
    };
    const scan = json(out, "scan");
    const plan = json(out, "plan");
    const selectedTheme = theme || previous?.theme || "dark";
    if (!["darkest", "dark", "medium", "light", "lightest"].includes(selectedTheme)) throw new Error("Unknown Playground theme.");
    const pluginRoot = fs.realpathSync(manifestRoot);
    const files = listFiles(pluginRoot);
    const manifest = JSON.parse(files["manifest.json"]);
    const panels = manifest.entrypoints?.filter((entry) => entry.type === "panel") || [];
    const webview = manifest.requiredPermissions?.webview;
    const hasWebview = webview != null && webview.allow !== "no";
    const playgroundWebview = contents(inputs[1]).includes("BOOT.webviews");
    const legacyWebview = hasWebview && !playgroundWebview;
    const previewPages = Object.keys(files).filter((file) => /\.html?$/i.test(file) && !file.startsWith("webview/"));
    const documents = [];
    const parser = new DOMParser();
    const views = [];
    try {
      for (const [index, extension] of scan.extensions.entries()) {
        const port = panels.find((entry) => entry.id === extension.id) || panels[index];
        const entry = port ? [port, ...(manifest.entrypoints || []).filter((item) => item !== port && item.type !== "panel")] : manifest.entrypoints;
        const main = typeof manifest.main === "string" ? manifest.main.replace(/^\.\//, "") : "";
        const render = (entryFile, content) => buildPreview({
          v: 1, name: scan.bundle.name, active: entryFile, theme: selectedTheme,
          size: extension.size, target: { app: plan.host, uxp: "auto" },
          files: { ...content, "manifest.json": JSON.stringify({ ...manifest, main: entryFile, entrypoints: entry }) }
        }, assets);
        const document = `uxp-${index}.html`;
        const panelFiles = Object.keys(files).filter((file) => /^webview\//.test(file));
        const canUseSourcePage = !plan.ui.startsWith("bolt-") && !hasWebview && previewPages.includes(extension.mainPath);
        const panelMain = canUseSourcePage ? extension.mainPath : main;
        const routes = new Map(previewPages.map((file, offset) => [file, file === panelMain ? document : `uxp-${index}-page-${offset}.html`]));
        const content = { ...files };
        if (!hasWebview) {
          for (const [file] of routes) {
            content[file] = linkedPage(files[file], file, routes, (target) => `/preview/${id}/uxp/${target}`, parser);
          }
        }
        const preview = render(panelMain, content);
        const save = (name, html) => {
          fs.writeFileSync(path.join(staging, name), html);
          documents.push(name);
        };
        save(document, legacyWebview && panelFiles.length ? webviewPreview(preview.html, `/preview/${id}/uxp/`) : preview.html);
        if (!hasWebview) {
          for (const [file, name] of routes) {
            if (name !== document) save(name, render(file, content).html);
          }
        }
        views.push({
          label: extension.menu || extension.id, size: extension.size,
          cep: extension.mainPath, uxp: document,
          warnings: [
            ...preview.compileErrors.map(({ file, message }) => `${file}: ${message}`),
            ...preview.missing.map((file) => `Missing UXP preview asset ${file}`),
            ...(!port ? ["No matching UXP panel entrypoint was found."] : []),
            ...(hasWebview ? ["The local WebView page is rendered in a browser frame. Verify the Adobe message bridge in the host."] : [])
          ]
        });
      }
    } finally {
      delete globalThis.DOMParser;
      dom.window.close();
    }
    for (const name of documents) fs.renameSync(path.join(staging, name), path.join(out, `${id}-${name}`));
    const metadata = { id, playground: root, theme: selectedTheme, views, documents, ...(legacyWebview ? { pluginRoot } : {}), ...(hasWebview && playgroundWebview ? { playgroundWebview: true } : {}) };
    fs.writeFileSync(path.join(staging, "previews.json"), JSON.stringify(metadata));
    fs.renameSync(path.join(staging, "previews.json"), path.join(out, "previews.json"));
    const expired = previous?.documents || previous?.views?.map((view) => view.uxp) || [];
    for (const name of expired) fs.rmSync(path.join(out, `${previous.id}-${name}`), { force: true });
    return metadata;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

export function previewState(out) {
  const preview = previewMetadata(out);
  const scan = json(out, "scan");
  const id = preview?.id || scan.previewId || crypto.createHash("sha256").update(out).digest("hex");
  const prefix = `/preview/${id}`;
  return {
    theme: preview?.theme || "dark",
    views: (preview?.views || scan.extensions.map((entry) => ({
      label: entry.menu || entry.id, size: entry.size, cep: entry.mainPath, warnings: []
    }))).map((view) => ({
      ...view,
      cep: `${prefix}/cep/${view.cep.split("/").map(encodeURIComponent).join("/")}`,
      uxp: view.uxp ? `${prefix}/uxp/${view.uxp}` : null
    }))
  };
}

export function previewResponse(out, pathname) {
  const match = /^\/preview\/([a-f0-9]+)\/(cep|uxp)\/(.+)$/.exec(pathname);
  if (!match) return null;
  const [, id, kind, route] = match;
  const preview = previewMetadata(out);
  const scan = json(out, "scan");
  const current = preview?.id || scan.previewId || crypto.createHash("sha256").update(out).digest("hex");
  if (id !== current) return null;
  const relative = decodeURIComponent(route);
  if (kind === "uxp") {
    if (preview?.documents?.includes(relative) || preview?.views.some((view) => view.uxp === relative)) {
      return { type: "text/html", playgroundWebview: preview.playgroundWebview, bytes: fs.readFileSync(path.join(out, `${id}-${relative}`)) };
    }
    if (!preview?.pluginRoot || !relative.startsWith("webview/")) return null;
    const type = textTypes[path.extname(relative).toLowerCase()] || binaryTypes[path.extname(relative).toLowerCase()];
    const file = inside(preview.pluginRoot, relative);
    return type && file ? { type, nested: true, bytes: fs.readFileSync(file) } : null;
  }
  const ext = path.extname(relative).toLowerCase();
  const type = textTypes[ext] || binaryTypes[ext];
  if (!type) return null;
  const file = inside(fs.realpathSync(scan.input), relative);
  if (!file) return null;
  return { type, bytes: fs.readFileSync(file) };
}
