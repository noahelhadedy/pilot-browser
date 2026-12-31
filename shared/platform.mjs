// Pilot: everything that differs between macOS, Windows and Linux, and between browsers. No dependencies.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const WIN = process.platform === "win32";
export const MAC = process.platform === "darwin";
export const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, "AppData", "Local");
const ROAMING = process.env.APPDATA || path.join(HOME, "AppData", "Roaming");
const CONFIG = process.env.XDG_CONFIG_HOME || path.join(HOME, ".config");
// Newer Firefox on Linux keeps profiles in ~/.config/mozilla, unless ~/.mozilla/firefox is there. Never create that one: Firefox
// would switch over and the user's profile would seem gone. Local helpers stay in ~/.mozilla/native-messaging-hosts either way.
const MOZ = path.join(HOME, ".mozilla");
const FOX = fs.existsSync(path.join(MOZ, "firefox")) ? path.join(MOZ, "firefox") : path.join(CONFIG, "mozilla", "firefox");
const SUPPORT = path.join(HOME, "Library", "Application Support");

// Where the running connections live (only this user can read it).
export const RUN_DIR = WIN ? path.join(LOCAL, "Pilot") : path.join(HOME, ".cache", "pilot");
export const HOST_NAME = "com.pilot.bridge";
export const EXT_ID = "ahijcnbnolfglalpekapnnjnbefkplfk";
export const FIREFOX_ID = "pilot@pilot-browser";

// data: the browser's own folder (it holds "Local State" and one folder per profile).
// hosts: where the browser looks for local helpers, when that isn't <data>/NativeMessagingHosts. reg: the same on Windows.
export const BROWSERS = {
  chrome: { name: "Google Chrome", mac: "Google/Chrome", linux: "google-chrome", win: [LOCAL, "Google/Chrome/User Data"], reg: "Google\\Chrome", exe: "Google/Chrome/Application/chrome.exe", bin: ["google-chrome", "google-chrome-stable"] },
  "chrome-beta": { name: "Google Chrome Beta", mac: "Google/Chrome Beta", linux: "google-chrome-beta", win: [LOCAL, "Google/Chrome Beta/User Data"], reg: "Google\\Chrome Beta", exe: "Google/Chrome Beta/Application/chrome.exe", bin: ["google-chrome-beta"] },
  "chrome-canary": { name: "Google Chrome Canary", mac: "Google/Chrome Canary", linux: "google-chrome-canary", win: [LOCAL, "Google/Chrome SxS/User Data"], reg: "Google\\Chrome SxS", exe: "Google/Chrome SxS/Application/chrome.exe", bin: ["google-chrome-canary"] },
  chromium: { name: "Chromium", mac: "Chromium", linux: "chromium", win: [LOCAL, "Chromium/User Data"], reg: "Chromium", exe: "Chromium/Application/chrome.exe", bin: ["chromium", "chromium-browser"] },
  edge: { name: "Microsoft Edge", mac: "Microsoft Edge", linux: "microsoft-edge", win: [LOCAL, "Microsoft/Edge/User Data"], reg: "Microsoft\\Edge", exe: "Microsoft/Edge/Application/msedge.exe", bin: ["microsoft-edge", "microsoft-edge-stable"] },
  brave: { name: "Brave Browser", mac: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser", win: [LOCAL, "BraveSoftware/Brave-Browser/User Data"], reg: "BraveSoftware\\Brave-Browser", exe: "BraveSoftware/Brave-Browser/Application/brave.exe", bin: ["brave-browser", "brave"] },
  vivaldi: { name: "Vivaldi", mac: "Vivaldi", linux: "vivaldi", win: [LOCAL, "Vivaldi/User Data"], reg: "Vivaldi", exe: "Vivaldi/Application/vivaldi.exe", bin: ["vivaldi", "vivaldi-stable"] },
  opera: { name: "Opera", mac: "com.operasoftware.Opera", linux: "opera", win: [ROAMING, "Opera Software/Opera Stable"], reg: "Opera Software", exe: "Programs/Opera/opera.exe", bin: ["opera"] },
  arc: { name: "Arc", mac: "Arc/User Data", win: [LOCAL, "Packages/TheBrowserCompany.Arc_ttt1ap7aakyb4/LocalCache/Local/Arc/User Data"], reg: "Arc" },
  dia: { name: "Dia", mac: "Dia/User Data", also: "Dia" }, // also: users report this folder for its helpers, so the manifest goes in both
  comet: { name: "Comet", mac: "Comet", win: [LOCAL, "Perplexity/Comet/User Data"], reg: "Perplexity\\Comet", exe: "Perplexity/Comet/Application/comet.exe" },
  safari: { name: "Safari", safari: true }, // macOS only, no extension: see safari/safari.mjs
  firefox: { name: "Firefox", firefox: true, mac: "Firefox", linux: path.relative(CONFIG, FOX), win: [ROAMING, "Mozilla/Firefox"], reg: "Mozilla", exe: "Mozilla Firefox/firefox.exe", bin: ["firefox"] },
};

export function dataDir(id) {
  const b = BROWSERS[id];
  if (!b) return null;
  if (WIN) return b.win ? path.join(b.win[0], ...b.win[1].split("/")) : null;
  if (MAC) return b.mac ? path.join(SUPPORT, b.mac) : null;
  return b.linux ? path.join(CONFIG, b.linux) : null;
}
// The folder the browser reads helper manifests from (macOS and Linux; Windows uses the registry).
export function hostsDir(id) {
  if (BROWSERS[id].safari) return null;
  if (BROWSERS[id].firefox) return MAC ? path.join(SUPPORT, "Mozilla", "NativeMessagingHosts") : path.join(MOZ, "native-messaging-hosts");
  const d = dataDir(id);
  return d && path.join(d, "NativeMessagingHosts");
}
// Every folder the manifest goes in.
export const hostsDirs = (id) => [hostsDir(id), ...(MAC && BROWSERS[id].also ? [path.join(SUPPORT, BROWSERS[id].also, "NativeMessagingHosts")] : [])].filter(Boolean);
export function exePath(id) {
  const b = BROWSERS[id];
  if (!b) return null;
  if (WIN) {
    if (!b.exe) return null;
    for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], LOCAL]) {
      const p = root && path.join(root, ...b.exe.split("/"));
      if (p && fs.existsSync(p)) return p;
    }
    return null;
  }
  if (MAC) {
    for (const root of ["/Applications", path.join(HOME, "Applications")]) {
      const p = path.join(root, b.name + ".app");
      if (fs.existsSync(p)) return p;
    }
    return null;
  }
  for (const n of b.bin || []) for (const d of String(process.env.PATH || "").split(":").concat(["/usr/bin", "/usr/local/bin", "/snap/bin"])) {
    const p = path.join(d, n);
    if (d && fs.existsSync(p)) return p;
  }
  return null;
}
export const installed = () => Object.keys(BROWSERS).filter((id) => !BROWSERS[id].safari).filter((id) => exePath(id) || (dataDir(id) && fs.existsSync(path.join(dataDir(id), BROWSERS[id].firefox ? "profiles.ini" : "Local State"))));

// ---- one connection per browser profile ----
// id: the profile's email (or profile-xxxx), plus "+edge", "+firefox"... for every browser that isn't Google Chrome.
const safe = (s) => String(s).replace(/[^A-Za-z0-9@._+-]/g, "_").slice(0, 60);
export const makeId = (email, browser) => safe(!browser || browser === "chrome" ? email : `${String(email).slice(0, 59 - browser.length)}+${browser}`);
export function splitId(id) {
  const m = /^(.*)\+([a-z-]+)$/.exec(id);
  return m && BROWSERS[m[2]] ? { email: m[1], browser: m[2] } : { email: id, browser: "chrome" };
}
// macOS and Linux: a Unix socket <id>.sock. Windows has no such files: <id>.pipe is a small file that names the pipe.
// The pipe's name is new and random every time, and only this user can read the file.
const sockFile = (id) => path.join(RUN_DIR, safe(id) + ".sock");
const pipeFile = (id) => path.join(RUN_DIR, safe(id) + ".pipe");
export const marker = (id) => (WIN ? pipeFile(id) : sockFile(id));
export function address(id) {
  if (!WIN) return fs.existsSync(sockFile(id)) ? sockFile(id) : null;
  try { return fs.readFileSync(pipeFile(id), "utf8").trim() || null; } catch { return null; }
}
export const canConnect = (id) => new Promise((res) => {
  const a = address(id);
  if (!a) return res(false);
  const s = net.createConnection(a);
  s.on("connect", () => { s.destroy(); res(true); });
  s.on("error", () => res(false));
});
export function listIds() {
  const ext = WIN ? ".pipe" : ".sock";
  try { return fs.readdirSync(RUN_DIR).filter((f) => f.endsWith(ext)).map((f) => f.slice(0, -ext.length)); } catch { return []; }
}

// Which profile folder belongs to this email, from the browser's "Local State". A profile that isn't signed in can't be
// recognised, unless it is the only one.
export function profileDir(id) {
  const { email, browser } = splitId(id);
  try {
    const ls = JSON.parse(fs.readFileSync(path.join(dataDir(browser), "Local State"), "utf8"));
    const all = Object.entries((ls.profile && ls.profile.info_cache) || {});
    for (const [dir, v] of all) if (String(v.user_name || "").toLowerCase() === email.toLowerCase()) return dir;
    if (email.startsWith("profile-") && all.length === 1) return all[0][0];
  } catch {}
  return null;
}
// The command that opens a profile in the background. Without an address the browser starts with no window at all.
export function openCommand(id, dir, url = "--no-startup-window") {
  const { browser } = splitId(id);
  const b = BROWSERS[browser];
  const args = b.firefox ? [url] : [`--profile-directory=${dir}`, url];
  if (MAC) return { cmd: "/usr/bin/open", args: ["-g", "-na", b.name, "--args", ...args] }; // -g: never takes the focus
  const exe = exePath(browser);
  return exe && { cmd: exe, args };
}

// Files Claude may put into a page or save: normal user folders only.
const TEMP = WIN ? [os.tmpdir()] : ["/private/tmp", "/tmp", "/private/var/folders", "/var/folders"];
export const FILE_ROOTS = ["Documents", "Downloads", "Desktop", "Pictures", "Movies", "Videos", "Music"].map((d) => path.join(HOME, d))
  .concat(WIN && process.env.OneDrive ? ["Documents", "Desktop", "Pictures"].map((d) => path.join(process.env.OneDrive, d)) : [])
  .concat(TEMP)
  .map((p) => { try { return fs.realpathSync.native(p); } catch { return p; } });
const fold = (p) => (WIN ? p.toLowerCase() : p);
export const inRoots = (real) => FILE_ROOTS.some((r) => fold(real) === fold(r) || fold(real).startsWith(fold(r) + path.sep));

export function which(name) {
  if (WIN) {
    // Not where.exe: it answers in the console's old alphabet, so a user folder named in Arabic comes back as question marks.
    const dirs = String(process.env.PATH || "").split(";").map((d) => d.trim().replace(/^"|"$/g, "")).filter(Boolean);
    for (const ext of [".exe", ".cmd", ".bat"])
      for (const d of dirs) {
        const p = path.join(d, name + ext);
        try { if (fs.statSync(p).isFile()) return p; } catch {}
      }
    return null;
  }
  try { return execFileSync("/usr/bin/which", [name], { stdio: ["ignore", "pipe", "ignore"] }).toString().split("\n").filter(Boolean)[0] || null; } catch { return null; }
}
