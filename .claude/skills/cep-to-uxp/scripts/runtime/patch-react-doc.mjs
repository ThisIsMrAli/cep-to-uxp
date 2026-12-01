import fs from "node:fs";
import path from "node:path";

const file = path.resolve(process.argv[2] || path.join(process.cwd(), "..", "panel.js"));
if (!fs.existsSync(file)) {
  process.stderr.write(`Bundle not found: ${file}\nBuild the bolt app first, then pass the bundle path.\n`);
  process.exit(1);
}
const source = fs.readFileSync(file, "utf8");
const from = /function\s+([\w$]+)\s*\(\s*([\w$]+)\s*\)\s*\{\s*return\s+(?:\2\.nodeType\s*===\s*9|9\s*===\s*\2\.nodeType)\s*\?\s*\2\s*:\s*\2\.ownerDocument\s*;?\s*\}/g;
let patched = 0;
const output = source.replace(from, (_match, name, node) => {
  patched += 1;
  const doc = node === "d" ? "doc" : "d";
  return `function ${name}(${node}){var ${doc}=${node}&&${node}.nodeType===9?${node}:${node}&&${node}.ownerDocument;return ${doc}&&typeof ${doc}.createElement==="function"?${doc}:document}`;
});
if (patched) {
  fs.writeFileSync(file, output);
  process.stdout.write(`patched ${path.basename(file)} document lookup\n`);
} else if (/typeof (d|doc)\.createElement==="function"\?\1:document/.test(source)) {
  process.stdout.write(`${path.basename(file)} document lookup already safe\n`);
} else {
  process.stderr.write(`${path.basename(file)} has no recognized React document lookup. Check that this is the React bundle, then reproduce the panel startup in Adobe before making a manual patch.\n`);
  process.exitCode = 1;
}
