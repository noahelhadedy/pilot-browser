// Pilot installer for macOS, Windows and Linux. Started by install.sh or install.cmd. Safe to run again, e.g. to add
// another profile or browser. --browser arc: also set up a browser it didn't find by itself. --setup-only: don't wait.
// --update: get the newest release and put it in place of this one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { WIN, MAC, HOME, HOST_NAME, EXT_ID, FIREFOX_ID, BROWSERS, installed, hostsDir, hostsDirs, listIds, canConnect, splitId, which } from "./shared/platform.mjs";
import { versionIn, latest, newer, tarball } from "./shared/update.mjs";

const SRC = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(HOME, "Pilot");
const NODE = process.execPath;
const say = (s = "") => console.log(s);
const stop = (s) => { say(s); process.exit(1); };
if (Number(process.versions.node.split(".")[0]) < 18) stop(`Node.js 18 or newer is needed (you have ${process.version}).`);
if (!WIN && !MAC && process.platform !== "linux") stop(`Pilot works on macOS, Windows and Linux (this is ${process.platform}).`);

// The new release's own installer puts its files in place (--files-only), so an update can also change how that is done.
async function update() {
  if (!versionIn(APP)) stop("Pilot is not installed yet. Run the installer without --update.");
  if (fs.existsSync(path.join(APP, ".git"))) stop(`${APP} is a git folder. Run "git pull" in it, then the installer.`);
  const have = versionIn(APP);
  let v;
  try { v = await latest(20000); } catch {}
  if (!v) stop("Could not reach GitHub to look for a new version. Nothing was changed.");
  if (!newer(v, have)) { say(`Pilot ${have} is the newest version.`); return; }
  say(`Updating Pilot ${have} to ${v}...`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-update-"));
  try {
    const r = await fetch(tarball(v), { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
    fs.writeFileSync(path.join(tmp, "pilot.tar.gz"), Buffer.from(await r.arrayBuffer()));
    // Windows has its own tar. One from Git Bash, found first on the PATH, would take C: for another computer.
    const t = spawnSync(WIN ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar", ["-xzf", "pilot.tar.gz"], { cwd: tmp, encoding: "utf8" });
    if (t.status !== 0) throw new Error(`the download could not be unpacked: ${t.stderr || t.error}`);
    const dir = fs.readdirSync(tmp).map((f) => path.join(tmp, f)).find((f) => versionIn(f) === v && fs.existsSync(path.join(f, "install.mjs")));
    if (!dir) throw new Error("the download is not the version it should be");
    const i = spawnSync(NODE, [path.join(dir, "install.mjs"), "--files-only"], { encoding: "utf8" });
    if (i.status !== 0) throw new Error(i.stdout || i.stderr || String(i.error));
  } catch (e) {
    process.exitCode = 1;
    say(`The update did not work: ${e.message}\n${versionIn(APP) === have ? `You still have Pilot ${have}.` : "Run it again, or install Pilot again from GitHub."}`);
    return;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  say(`Done: Pilot ${v}. Open a new Claude Code session to use it. A browser takes it the next time Claude uses it after a quiet minute.\nWhat is new: https://github.com/noahelhadedy/pilot-browser/releases`);
}
if (process.argv.includes("--update")) {
  await update();
  process.exit();
}

// Not fs.cpSync: on Windows some Node versions break it on folders with letters outside English (C:\\Users\\Zoé).
function copy(from, to) {
  if (!fs.statSync(from).isDirectory()) return fs.writeFileSync(to, fs.readFileSync(from));
  fs.mkdirSync(to, { recursive: true });
  for (const f of fs.readdirSync(from)) copy(path.join(from, f), path.join(to, f));
}
// 1. Copy to a fixed place, so the downloaded folder can be deleted.
if (fs.realpathSync.native(SRC) !== (fs.existsSync(APP) ? fs.realpathSync.native(APP) : "")) {
  fs.mkdirSync(APP, { recursive: true });
  for (const f of ["extension", "extension-firefox", "safari", "host", "server", "shared", "install.mjs", "install.sh", "install.cmd", "README.md", "LICENSE"])
    if (fs.existsSync(path.join(SRC, f))) copy(path.join(SRC, f), path.join(APP, f));
}
// Firefox: the same extension with its own manifest and a layer for what Firefox does differently.
const FF = path.join(APP, "extension-firefox");
copy(path.join(APP, "extension", "background.js"), path.join(FF, "background.js"));
copy(path.join(APP, "extension", "icons"), path.join(FF, "icons"));

// 2. Let each browser start Pilot's local helper. Browsers have a bare PATH, so node goes in with its full path.
if (!WIN) {
  // node.sh finds another Node if this one is removed later (an nvm or Homebrew update).
  fs.writeFileSync(path.join(APP, "node.sh"), `#!/bin/bash
for n in "${NODE}" /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node "$HOME"/.nvm/versions/node/*/bin/node "$HOME"/.volta/bin/node; do
  [ -x "$n" ] && exec "$n" "$@"
done
echo "Pilot: Node.js was not found. Install it from https://nodejs.org" >&2
exit 1
`);
  fs.chmodSync(path.join(APP, "node.sh"), 0o755);
}
const asked = process.argv.flatMap((a, i, all) => (all[i - 1] === "--browser" ? [a] : []));
for (const b of asked) if (!BROWSERS[b]) stop(`Unknown browser "${b}". Known: ${Object.keys(BROWSERS).join(", ")}`);
// Safari has no extension to load: asked for by name, it is set up on its own.
const safari = asked.includes("safari");
if (safari && !MAC) stop("Safari is only on macOS.");
const browsers = safari ? [] : [...new Set([...installed(), ...asked])];
const filesOnly = process.argv.includes("--files-only"); // an update: everything else is set up already
if (!browsers.length && !safari && !filesOnly) stop("No supported browser was found. Install Google Chrome, Edge, Brave, Vivaldi, Opera, Chromium or Firefox, open it once, then run this again.");
const done = [];
// Some of them (Brave on a Mac, Opera on Windows) look for helpers in Google Chrome's place instead of their own. One
// helper there serves them all: the extension itself says which browser it is in.
const chromeToo = (id) => !BROWSERS[id].firefox && !browsers.includes("chrome");
for (const id of browsers) {
  const b = BROWSERS[id];
  // A batch file can only hold plain letters, a user name may have others: let Windows fill in the home folder.
  const node = WIN && NODE.toLowerCase().startsWith(HOME.toLowerCase() + "\\") ? "%USERPROFILE%" + NODE.slice(HOME.length) : NODE;
  const run = path.join(APP, "host", WIN ? `run-${id}.cmd` : `run-${id}.sh`);
  // %~dp0: this file's folder.
  if (WIN) fs.writeFileSync(run, `@echo off\r\n"${node}" "%~dp0host.mjs" --browser ${id} %*\r\n`);
  else {
    fs.writeFileSync(run, `#!/bin/bash\nexec "${APP}/node.sh" "${APP}/host/host.mjs" --browser ${id} "$@"\n`);
    fs.chmodSync(run, 0o755);
  }
  const manifest = JSON.stringify({
    name: HOST_NAME, description: "Pilot native host", path: run, type: "stdio",
    ...(b.firefox ? { allowed_extensions: [FIREFOX_ID] } : { allowed_origins: [`chrome-extension://${EXT_ID}/`] }),
  }, null, 2);
  if (WIN) {
    if (!b.reg) continue;
    const file = path.join(APP, "host", `manifest-${id}.json`);
    fs.writeFileSync(file, manifest);
    for (const reg of new Set([b.reg, ...(chromeToo(id) ? ["Google\\Chrome"] : [])])) execFileSync("reg.exe", ["add", `HKCU\\Software\\${reg}\\NativeMessagingHosts\\${HOST_NAME}`, "/ve", "/t", "REG_SZ", "/d", file, "/f"], { stdio: "ignore" });
  } else {
    if (!hostsDir(id)) continue;
    for (const dir of [...hostsDirs(id), ...(chromeToo(id) ? [hostsDir("chrome")] : [])]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, HOST_NAME + ".json"), manifest);
    }
  }
  done.push(id);
}

if (filesOnly) process.exit(0);

// 3. The one step browsers only allow by hand.
const chromium = done.filter((id) => !BROWSERS[id].firefox);
say(`\nPilot is copied to ${APP}\nReady for: ${safari ? "Safari" : done.map((id) => BROWSERS[id].name).join(", ")}`);
if (chromium.length) say(`
Now in ${chromium.length > 1 ? "the browser" : BROWSERS[chromium[0]].name}, in the profile Claude should use:
  1. Open chrome://extensions
  2. Turn on "Developer mode"
  3. Click "Load unpacked" and choose: ${path.join(APP, "extension")}${done.includes("brave") ? `
  4. In Brave, open brave://settings/downloads and turn off "Ask where to save each file before downloading",
     or every download waits for you in a Save window.` : ""}${done.includes("vivaldi") ? `
  4. In Vivaldi, open Settings, Downloads and turn on "Save Files to Default Location Without Asking",
     or every download waits for you.` : ""}`);
if (done.includes("firefox")) say(`
For Firefox instead:
  1. Open about:debugging#/runtime/this-firefox
  2. Click "Load Temporary Add-on" and choose: ${path.join(FF, "manifest.json")}
  Firefox forgets it when it closes, so this step is needed again after every restart.`);
if (safari) say(`
In Safari (nothing is installed in it; Pilot uses what macOS offers for controlling apps):
  1. Safari, Settings, Advanced: turn on "Show features for web developers"
  2. Safari, Settings, Developer: turn on "Allow JavaScript from Apple Events"
     This lets apps you allow in step 3 work in Safari's pages. Turn it off again if you stop using Pilot.
  3. macOS asks whether this app may control Safari: click Allow
  4. For pictures of pages: System Settings, Privacy & Security, Screen & System Audio Recording: turn on this app
  The app you use Claude Code in needs steps 3 and 4 too; macOS asks the first time.`);
if (process.argv.includes("--setup-only")) process.exit(0);
say(safari ? "\nWaiting for Safari's answer (up to 10 minutes)...\n" : "\nWaiting for the extension (up to 10 minutes)...\n");

const found = [];
if (safari) {
  const app = path.join(APP, "safari", "safari.mjs");
  let last = "";
  for (let i = 0; i < 150 && !found.length; i++) {
    let r = {};
    try { r = JSON.parse(spawnSync(NODE, [app, "--check"], { encoding: "utf8", timeout: 150000 }).stdout); } catch {}
    if (r.script === true) {
      say(r.picture ? "Safari works: pages and pictures." : "Safari works. Pictures don't yet: see step 4. Everything else is ready.");
      spawn(NODE, [app], { detached: true, stdio: "ignore" }).unref();
      for (let k = 0; k < 40 && !(await canConnect("mac+safari")); k++) await new Promise((r) => setTimeout(r, 500));
      found.push("mac+safari");
    } else {
      if (r.script && r.script !== last) say((last = r.script));
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  if (!found.length) stop("Safari did not let Pilot in. Follow the steps above, then run this again.");
}
for (let i = 0; i < 300 && !found.length; i++) {
  for (const id of listIds()) if (await canConnect(id)) found.push(id);
  if (!found.length) await new Promise((r) => setTimeout(r, 2000));
}
if (!found.length) stop("The extension did not connect. Check it is loaded and enabled, then run this again.");

// 4. Tell Claude Code about every connected profile.
const claude = which("claude");
// An npm install of Claude Code on Windows is a .cmd file: only cmd.exe can start it, and it needs its own quotes.
const runClaude = (args) => (claude && /\.(cmd|bat)$/i.test(claude)
  ? spawnSync(`"${claude}" ${args.map((a) => (/^[\w@.+-]+$/.test(a) ? a : `"${a}"`)).join(" ")}`, { shell: true, encoding: "utf8" })
  : spawnSync(claude, args, { encoding: "utf8" }));
const slug = (s) => s.replace(/[^A-Za-z0-9]/g, "-");
for (const id of found) {
  // sam@gmail.com is pilot-sam, sam@work.com is pilot-sam-work-com, and in Edge pilot-sam-edge: no two share a name.
  // Claude allows 64 characters for a tool's full name, so this part stays under 37.
  const { email, browser } = splitId(id);
  const tail = browser === "chrome" ? "" : "-" + browser;
  const old = "pilot-" + slug(email.split("@")[0]) + tail;
  let name = "pilot-" + slug(email.replace(/@gmail\.com$/, "")) + tail;
  if (name.length > 36) name = `${name.slice(0, 30)}-${crypto.createHash("sha1").update(id + "\n").digest("hex").slice(0, 5)}`;
  const server = [...(WIN ? [NODE] : [path.join(APP, "node.sh")]), path.join(APP, "server", "mcp.mjs"), "--email", id];
  if (claude) {
    runClaude(["mcp", "remove", "-s", "user", name]);
    if (old !== name && String(runClaude(["mcp", "get", old]).stdout).includes(`--email ${id}`)) runClaude(["mcp", "remove", "-s", "user", old]);
    const r = runClaude(["mcp", "add", "-s", "user", name, "--", ...server]);
    if (r.status !== 0) stop(`Claude Code did not accept ${name}: ${r.stderr || r.stdout || r.error}`);
    say(`Added to Claude Code: ${name} (${browser === "safari" ? "Safari on this Mac" : `${email} in ${BROWSERS[browser].name}`})`);
  } else {
    say("The claude command was not found. Once Claude Code is installed, run:");
    say(`  claude mcp add -s user ${name} -- ${server.map((a) => (/[^\w@.+-]/.test(a) ? `"${a}"` : a)).join(" ")}`);
  }
}
say("\nDone. Open a NEW Claude Code session and say: open example.com with Pilot");
