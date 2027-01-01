// Is there a newer Pilot, and where is it? Used by the installer (--update) and, once a day, by the MCP server.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WIN, RUN_DIR } from "./platform.mjs";

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO = process.env.PILOT_UPDATE_URL || "https://github.com/noahelhadedy/pilot-browser"; // the tests use their own
const STATE = path.join(RUN_DIR, "update.json");
const DAY = 24 * 3600 * 1000;

export const versionIn = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, "extension", "manifest.json"), "utf8")).version; } catch { return null; } };
export const VERSION = versionIn(APP);
export const tarball = (v) => `${REPO}/archive/refs/tags/v${v}.tar.gz`;
export const newer = (a, b) => {
  const x = String(a).split(".").map(Number), y = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
// GitHub answers this address with the newest release's address. Nothing about the user goes along.
export async function latest(ms = 5000) {
  const r = await fetch(`${REPO}/releases/latest`, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(ms) });
  return (/\/releases\/tag\/v(\d+\.\d+\.\d+)$/.exec(r.headers.get("location") || "") || [])[1] || null;
}

const read = () => { try { return JSON.parse(fs.readFileSync(STATE, "utf8")) || {}; } catch { return {}; } };
const write = (s) => { try { fs.writeFileSync(STATE, JSON.stringify(s)); } catch {} };
const off = () => fs.existsSync(path.join(APP, "no-update-check"));
// Asks at most once a day, for all sessions together, and never keeps a tool waiting.
export function checkDaily() {
  if (off() || Date.now() - (read().asked || 0) < DAY) return;
  write({ ...read(), asked: Date.now() });
  latest().then((v) => v && write({ ...read(), latest: v }), () => {});
}
// One line for Claude, once per new version.
export function notice() {
  const s = read();
  if (off() || !s.latest || s.told === s.latest || !newer(s.latest, VERSION)) return null;
  write({ ...s, told: s.latest });
  const cmd = WIN ? 'cmd /c "cd /d %USERPROFILE%\\Pilot && install.cmd --update"' : "bash ~/Pilot/install.sh --update";
  return `Pilot ${s.latest} is out (this is ${VERSION}). When you finish what the user asked, tell them once. To update they can run: ${cmd}   Only run it yourself if they say so.`;
}
