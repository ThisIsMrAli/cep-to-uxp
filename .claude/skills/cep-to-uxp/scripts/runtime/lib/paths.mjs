import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const skillRoot = path.resolve(here, "../../..");
export const assetsDir = path.join(skillRoot, "assets", "session-dashboard");

function homeBase() {
  if (!process.env.SKILL_TEST_HOME && process.env.NODE_TEST_CONTEXT) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "skill-home-"));
    process.env.SKILL_TEST_HOME = dir;
    process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  }
  if (process.env.SKILL_TEST_HOME) return process.env.SKILL_TEST_HOME;
  return process.env.HOME || os.homedir();
}

/** Read HOME at call time. os.homedir() is cached at process start, so a test that sets HOME later would still write the real home. */
export function homeDir() {
  return process.env.CEP_TO_UXP_STATE_DIR ? path.resolve(process.env.CEP_TO_UXP_STATE_DIR) : path.join(homeBase(), ".cep-to-uxp");
}

const pointer = () => path.join(homeDir(), "current.json");

export function rememberOut(out) {
  fs.mkdirSync(homeDir(), { recursive: true });
  fs.writeFileSync(pointer(), `${JSON.stringify({ out, at: new Date().toISOString() })}\n`);
}

export function rememberedOut() {
  try {
    const last = JSON.parse(fs.readFileSync(pointer(), "utf8")).out;
    return last && fs.existsSync(last) ? last : null;
  } catch {
    return null;
  }
}

/** `--out`, then SKILL_OUT, then the folder the last start wrote. */
export function resolveOut(explicit) {
  if (explicit) return path.resolve(explicit);
  if (process.env.SKILL_OUT) return path.resolve(process.env.SKILL_OUT);
  const last = rememberedOut();
  if (last) return last;
  throw new Error("No session folder. Run start.mjs first, or pass --out.");
}

const skillCommand = `node ${shellQuote(path.join(skillRoot, "scripts", "skill.mjs"))}`;

export function sessionBin() {
  return process.env.SKILL_SESSION_BIN || `${skillCommand} session`;
}

export function dashboardBin() {
  return process.env.SKILL_DASHBOARD_BIN || `${skillCommand} dashboard`;
}

export function shellQuote(value) {
  return "'" + String(value).replaceAll("'", "'\\''") + "'";
}
