// Test lab for Pilot: a real browser with its own empty profile and home folder, fake sites on this computer, and the
// real installer. Works on macOS, Windows and Linux with any Chromium browser: PILOT_BROWSER=edge node tests/tools.mjs
// PILOT_EXE: the browser's program, when it isn't in the usual place. HEADED=1: a real window (else headless).
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import http from "node:http"; import https from "node:https";
import net from "node:net"; import { spawn, execFileSync, execSync } from "node:child_process"; import readline from "node:readline"; import { fileURLToPath } from "node:url";
import { WIN, MAC, BROWSERS, exePath, EXT_ID } from "../shared/platform.mjs";
import { firefox } from "./firefox.mjs"; import { safari, safariCopy, safariNet } from "./safari.mjs";
export { WIN, MAC };
const SRC0 = process.env.PILOT_SRC || path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
export { SRC0 as SRC };
export const BROWSER = process.env.PILOT_BROWSER || "chrome";
export const FF = !!BROWSERS[BROWSER].firefox;
export const SAF = !!BROWSERS[BROWSER].safari;
export const LITE = FF || SAF; // no phones, dark mode and the like; clicks made by script
export const NAME = BROWSERS[BROWSER].name;
export const EXE = SAF ? "Safari" : process.env.PILOT_EXE || (() => { const p = exePath(BROWSER); if (!p) throw new Error(BROWSER + " is not installed here"); return MAC ? path.join(p, "Contents/MacOS", path.basename(p, ".app")) : p; })();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const until = async (f, ms = 15000, gap = 100) => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > e) return null; await sleep(gap); } };

const APP = (o) => `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Lab page</title><style>body{font:16px sans-serif;margin:20px}#drop,#pad{width:240px;height:70px;background:#eee}#menu{display:none}#hov:hover #menu{display:block}.tall{height:2600px}</style>
<nav><a href="/two">Second page</a> <a href="https://www.paypal.com/x" id=bad>Pay link</a> <a href="/two" target=_blank id=pop>New tab link</a> <a href="/file.bin" download id=dl>Download report</a></nav>
<main><h1>Lab heading</h1><p id=p>Hello from the lab. مرحبا يا سالم 🙂</p>
<button id=c onclick="this.dataset.n=+(this.dataset.n||0)+1;L('click '+event.isTrusted+' '+event.shiftKey)">Add to cart</button>
<button id=d ondblclick="L('dbl')">Double me</button><button id=r oncontextmenu="L('ctx');return false">Right me</button>
<div id=hov>Hover here<div id=menu>Secret menu item</div></div>
<form onsubmit="event.preventDefault();L('submit '+q.value)"><label>Search <input id=q type=search placeholder="Search products"></label><label>Email <input id=em type=email name=email></label><button>Go</button></form>
<label>Notes <textarea id=ta></textarea></label><label>Country <select id=se><option value=eg>Egypt</option><option value=sa>Saudi Arabia</option></select></label>
<label>Tags <select id=mu multiple><option>red</option><option>green</option><option>blue</option></select></label>
<label><input type=checkbox id=ck> Agree</label><label><input type=radio name=z id=ra value=1> Large</label><label>When <input type=date id=dt></label><label>Vol <input type=range id=rg min=0 max=10></label>
<div id=ce contenteditable aria-label="Rich editor">start</div>
<label>Password <input type=password id=pw></label><label>Code <input id=otp autocomplete=one-time-code></label><label>Card <input name=cardnumber id=cc autocomplete=cc-number></label>
<label>File <input type=file id=f multiple></label><div id=drop>Drop zone</div><div id=pad>Drag pad</div>
<button id=al onclick="alert('hi there');L('alert done')">Alert</button><button id=co onclick="L('confirm '+confirm('sure?'))">Confirm</button><button id=pr onclick="L('prompt '+prompt('name?','x'))">Prompt</button>
<button id=lo onclick="console.log('lab log',{a:1});console.error('lab error');setTimeout(()=>{throw new Error('lab boom')})">Log</button>
<button id=ap onclick="fetch('/api?token=supersecret123',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer abcdefghijklmnop123'},body:JSON.stringify({hello:'world',password:'hunter2hunter2'})}).then(r=>r.json()).then(j=>{out.textContent='api '+j.ok})">Call API</button>
<button id=la onclick="setTimeout(()=>out.textContent='late text',1200)">Later</button><button id=wo onclick="window.open('/two','w','width=500,height=500')">Popup window</button><button id=un onclick="onbeforeunload=e=>{e.preventDefault();return 'x'}">Dirty</button><p id=out></p>
<div id=sh></div><iframe id=i1 src="/frame?same" width=400 height=130></iframe><iframe id=i2 src="${o}/frame?cross" width=400 height=130></iframe><div class=tall></div><button id=bottom onclick="L('bottom')">Bottom button</button></main>
<script>const LOG=[];window.L=s=>LOG.push(s);sh.attachShadow({mode:'open'}).innerHTML='<button id=sb>Shadow button</button><input placeholder="Shadow field">';sh.shadowRoot.getElementById('sb').onclick=()=>L('shadow');
q.onkeydown=e=>L('key '+e.key);const D=document.getElementById('drop');D.ondragover=e=>e.preventDefault();D.ondrop=e=>{e.preventDefault();L('drop '+[...e.dataTransfer.files].map(f=>f.name+':'+f.size).join()+'|'+e.dataTransfer.getData('text/plain'))};
f.onchange=()=>L('files '+[...f.files].map(x=>x.name+':'+x.size).join());let dn=0;pad.onmousedown=()=>dn=1;pad.onmousemove=()=>dn&&dn++;onmouseup=()=>{if(dn){L('drag '+dn);dn=0}}</script>`;
const PAGES = {
  "/two": `<title>Second page</title><h1>Second</h1><a href="/app">back to app</a>`,
  "/frame": `<title>Frame</title><button onclick="this.textContent='Frame clicked'">Frame button</button><input placeholder="Frame field"><input type=password placeholder="Frame pass"><input type=file aria-label="Frame file" onchange="this.nextSibling.textContent=this.files[0].name"><span></span>`,
  "/blank": `<title>Blank</title><p>blank`,
  "/login": `<title>Login</title><form><input type=password id=pw><button>Sign in</button></form><script>setTimeout(()=>location.href='/home',+new URLSearchParams(location.search).get('t')||4000)</script>`,
  "/home": `<title>Home</title><p>welcome back`,
  "/loop": `<title>Busy</title><p>busy page<button onclick="const t=Date.now();while(Date.now()-t<8000);">Freeze</button>`,
  "/pdfish": `<title>Print me</title><h1>Printable</h1><p>selectable text`,
  "/bankframe": `<title>Shop</title><p>Checkout<iframe src="https://www.paypal.com/frame" width=400 height=200></iframe>`,
};
// Real Safari has no switch to accept any certificate: this one names the made-up sites, and the test machine trusts it.
const SITES = ["shop.example", "other.example", "busy.example", "example.com", "www.paypal.com", "paypal.com", "www.linkedin.com", "google.com", "mybank.com", "coinbase.com", "binance.com"];
export async function sites() {
  const dir = fs.mkdtempSync(path.join(process.env.LAB_TMP || os.tmpdir(), "cert-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", dir + "/k", "-out", dir + "/c", "-days", "2", "-subj", "/CN=lab", ...(SAF ? ["-addext", "subjectAltName=" + SITES.map((s) => "DNS:" + s).join(), "-addext", "extendedKeyUsage=serverAuth"] : [])], { stdio: "ignore" });
  if (SAF) fs.copyFileSync(dir + "/c", path.join(os.tmpdir(), "pilot-lab-cert.pem"));
  const hits = [];
  const h = (req, res) => {
    const u = new URL(req.url, "http://x"); hits.push(`${req.headers.host}${req.url}`);
    const html = (s) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(s); };
    if (u.pathname === "/app") return html(APP("https://other.example"));
    if (u.pathname === "/api") { res.setHeader("content-type", "application/json"); res.setHeader("set-cookie", "sid=zzzzzzzzzzzz"); return res.end('{"ok":true,"access_token":"tok_1234567890","name":"lab"}'); }
    if (u.pathname === "/file.bin") { res.setHeader("content-disposition", "attachment; filename=report.bin"); return res.end(Buffer.alloc(300000, 7)); }
    if (u.pathname === "/slowfile") { res.setHeader("content-disposition", "attachment; filename=slow.bin"); res.write("a"); return setTimeout(() => res.end("b"), 2500); }
    if (u.pathname === "/slow") return setTimeout(() => html("<title>Slow</title>slow ok"), +u.searchParams.get("t") || 2000);
    if (u.pathname === "/hang") return;
    if (u.pathname === "/lang") return html("<title>Lang</title>" + (req.headers["accept-language"] || "none"));
    if (u.pathname === "/redir") { res.statusCode = 302; res.setHeader("location", u.searchParams.get("to")); return res.end(); }
    if (u.pathname === "/heavy") { const n = +u.searchParams.get("n") || 4000; return html(`<title>Heavy</title><main>${Array.from({ length: n }, (_, i) => `<div class=row><span>Item number ${i}</span> <a href="/two?i=${i}">Open ${i}</a> <button>Buy ${i}</button><p>Some text for row ${i} lorem ipsum dolor</p></div>`).join("")}</main>`); }
    if (u.pathname === "/big") return html(`<title>Big</title><main>${("<p>"+"نص عربي طويل 🙂 ".repeat(20)).repeat(3000)}</main>`);
    if (PAGES[u.pathname]) return html(PAGES[u.pathname]);
    res.statusCode = 404; html("<title>404</title>not found");
  };
  const a = http.createServer(h), b = https.createServer({ key: fs.readFileSync(dir + "/k"), cert: fs.readFileSync(dir + "/c") }, h);
  await Promise.all([a, b].map((s) => new Promise((r) => s.listen(0, "127.0.0.1", r))));
  return { http: a.address().port, https: b.address().port, hits, stop: () => { a.closeAllConnections(); b.closeAllConnections(); a.close(); b.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
export function newHome() {
  // short path: a Unix socket path can hold 104 bytes at most
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(WIN ? os.tmpdir() : MAC ? "/private/tmp" : "/tmp", "plab-")));
  for (const d of ["Downloads", "Documents", "bin"]) fs.mkdirSync(path.join(home, d));
  if (FF && process.platform === "linux") fs.mkdirSync(home + "/.config/mozilla/firefox", { recursive: true }); // where new versions live
  fakeClaude(home);
  return home;
}
// Stands in for Claude Code: writes down what the installer asks it to do.
export function fakeClaude(home) {
  fs.mkdirSync(path.join(home, "bin"), { recursive: true });
  // %~dp0 = the folder this file is in: a folder name written into the file itself would be read in the console's old alphabet
  if (WIN) fs.writeFileSync(path.join(home, "bin", "claude.cmd"), `@echo off\r\necho %*>> "%~dp0..\\claude.log"\r\n`);
  else fs.writeFileSync(home + "/bin/claude", `#!/bin/bash\necho "$*" >> "${home}/claude.log"\n`, { mode: 0o755 });
}
export const envFor = (home, extra = {}) => {
  if (WIN) for (const d of ["Local", "Roaming"]) fs.mkdirSync(path.join(home, "AppData", d), { recursive: true }); // Chrome needs them to know its own folders
  const env = { PILOT_UPDATE_URL: "http://127.0.0.1:9", ...process.env, HOME: home, ...(MAC ? { CFFIXED_USER_HOME: home } : {}), ...(WIN ? { USERPROFILE: home, LOCALAPPDATA: path.join(home, "AppData", "Local"), APPDATA: path.join(home, "AppData", "Roaming") } : {}) };
  delete env.XDG_CONFIG_HOME;
  const k = Object.keys(env).find((x) => x.toUpperCase() === "PATH"); env[k] = path.join(home, "bin") + path.delimiter + env[k];
  return { ...env, ...extra };
};
export const runDir = (home) => (WIN ? path.join(home, "AppData", "Local", "Pilot") : path.join(home, ".cache", "pilot"));
export const addressOf = (home, id) => (WIN ? fs.readFileSync(path.join(runDir(home), id + ".pipe"), "utf8") : path.join(runDir(home), id + ".sock"));
export const ids = (home) => { try { return fs.readdirSync(runDir(home)).filter((f) => /\.(sock|pipe)$/.test(f)).map((f) => f.slice(0, -5)); } catch { return []; } };
// The helper manifest the installer made, wherever this system keeps it.
export function manifestOf(home, id = BROWSER) {
  if (WIN) { return execFileSync("powershell.exe", ["-NoProfile", "-Command", `[Console]::OutputEncoding=[Text.Encoding]::UTF8; (Get-Item 'HKCU:\\Software\\${BROWSERS[id].reg}\\NativeMessagingHosts\\com.pilot.bridge').GetValue('')`]).toString().trim(); }
  if (BROWSERS[id].firefox) return path.join(home, MAC ? "Library/Application Support/Mozilla/NativeMessagingHosts" : ".mozilla/native-messaging-hosts", "com.pilot.bridge.json");
  return path.join(home, MAC ? "Library/Application Support" : ".config", BROWSERS[id][MAC ? "mac" : "linux"], "NativeMessagingHosts/com.pilot.bridge.json");
}
export function install(home, args = []) {
  const SRC = SAF ? safariCopy(home, SRC0) : SRC0;
  const p = WIN ? spawn("cmd.exe", ["/d", "/c", path.join(SRC, "install.cmd"), "--browser", BROWSER, ...args], { env: envFor(home) }) : spawn("bash", [path.join(SRC, "install.sh"), "--browser", BROWSER, ...args], { env: envFor(home) }); let out = "";
  p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d));
  const done = new Promise((r) => p.on("close", (code) => r({ code, out }))); return { p, done, get out() { return out; }, kill() { if (WIN) { try { execFileSync("taskkill", ["/pid", String(p.pid), "/t", "/f"], { stdio: "ignore" }); } catch {} } else p.kill(); } };
}
// With its own data folder a browser on macOS and Linux looks for helpers there; Windows always uses the registry.
export function linkManifest(home, dir) {
  if (WIN) return;
  fs.mkdirSync(dir + "/NativeMessagingHosts", { recursive: true }); const m = manifestOf(home);
  if (fs.existsSync(m)) fs.copyFileSync(m, dir + "/NativeMessagingHosts/com.pilot.bridge.json");
}
export async function chrome(home, st, { udd = "udd", headed = false, ext = true, args = [], prefs } = {}) {
  const dir = path.join(home, udd); fs.mkdirSync(dir, { recursive: true });
  if (SAF) return safari({ home, st });
  if (FF) return firefox({ exe: EXE, home, env: envFor(home), dir, st, headed: headed || !!process.env.HEADED, ext });
  // Brave asks where to save every file; the install steps turn that off. (prefs: what a user could have set.)
  const p0 = path.join(dir, "Default", "Preferences"); if (!prefs && BROWSER === "brave") prefs = { download: { prompt_for_download: false } };
  if (!prefs && BROWSER === "vivaldi") prefs = { vivaldi: { downloads: { start_automatically: true }, startup: { has_seen_feature: 99 } }, extensions: { ui: { developer_mode: true } } };
  if (prefs && !fs.existsSync(p0)) { fs.mkdirSync(path.dirname(p0), { recursive: true }); fs.writeFileSync(p0, JSON.stringify(prefs)); }
  linkManifest(home, dir);
  const args0 = [`--user-data-dir=${dir}`, "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", ...((headed && !process.env.HEADLESS) || process.env.HEADED ? [] : ["--headless=new"]), ...(WIN ? ["--do-not-de-elevate"] : []), "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic", "--ignore-certificate-errors", "--window-size=1440,900",
    ...(process.platform === "linux" ? ["--no-sandbox"] : []), "--disable-features=DisableLoadExtensionCommandLineSwitch,HttpsUpgrades,HttpsFirstBalancedModeAutoEnable", `--host-resolver-rules=MAP *:443 127.0.0.1:${st.https}, MAP *:80 127.0.0.1:${st.http}, EXCLUDE localhost, EXCLUDE 127.0.0.1`, ...args.map((a) => a.replace("PILOT", path.join(home, "Pilot", "extension"))), "about:blank"];
  let err = ""; const p = spawn(EXE, args0, { env: envFor(home), stdio: ["pipe", "ignore", "pipe", "pipe", "pipe"] });
  p.stderr.on("data", (d) => (err += d)); p.on("error", (e) => (err += e));
  const c = cdp(p.stdio[3], p.stdio[4]);
  const v = await Promise.race([c.send("Browser.getVersion"), sleep(30000)]); if (!v) throw new Error("the browser did not start: " + err.slice(0, 800));
  if (ext) {
    // Developer mode on, like after the real install steps: without it Chrome switches the extension off on a reload
    let on = false;
    for (let k = 0; k < 6 && !on; k++) {
      const { targetId } = await c.send("Target.createTarget", { url: "chrome://extensions" }); if (BROWSER === "vivaldi") await sleep(2000 + k * 1000); // it swaps the page while loading, and what was attached before that never answers
      const { sessionId } = await c.send("Target.attachToTarget", { targetId, flatten: true });
      const set = () => c.send("Runtime.evaluate", { expression: "typeof chrome.developerPrivate==='object' && chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}).then(()=>true)", awaitPromise: true, returnByValue: true }, sessionId).then((r) => r.result?.value, () => false);
      on = await Promise.race([until(set, 4000), sleep(5000)]); await c.send("Target.closeTarget", { targetId });
    }
    if (!on) console.log("developer mode could not be switched on");
    // What the "Load unpacked" button does. Kept by the browser when it restarts with the same folder.
    const r = await c.send("Extensions.loadUnpacked", { path: path.join(home, "Pilot", "extension") }); if (r.id !== EXT_ID) throw new Error("wrong extension id " + r.id);
  }
  return { p, dir, version: v.product, cdp: c, openUserTab: (url) => c.send("Target.createTarget", { url, newWindow: true }), get err() { return err; }, async kill() { const gone = new Promise((r) => (p.exitCode !== null || p.signalCode ? r() : p.on("close", r))); c.send("Browser.close").catch(() => {}); await Promise.race([gone, sleep(5000)]); p.kill(); await Promise.race([gone, sleep(5000)]); await sleep(WIN ? 800 : 0); } };
}
export function cdp(out, inp) {
  let n = 0, buf = Buffer.alloc(0); const w = new Map(); out.on("error", () => {}); inp.on("error", () => {});
  inp.on("data", (d) => { buf = Buffer.concat([buf, d]); let i; while ((i = buf.indexOf(0)) >= 0) { const m = JSON.parse(buf.subarray(0, i).toString()); buf = buf.subarray(i + 1); const f = w.get(m.id); if (f) { w.delete(m.id); m.error ? f[1](new Error(m.error.message)) : f[0](m.result); } } });
  const send = (method, params = {}, sessionId) => new Promise((r, j) => { w.set(++n, [r, j]); setTimeout(() => j(new Error("the browser did not answer " + method)), 40000).unref(); out.write(JSON.stringify({ id: n, method, params, sessionId }) + "\0"); });
  // run code inside the extension's own worker
  const worker = async (expr) => { const t = (await send("Target.getTargets")).targetInfos.find((x) => x.type === "service_worker" && x.url.includes(EXT_ID)); if (!t) return null; const { sessionId } = await send("Target.attachToTarget", { targetId: t.targetId, flatten: true });
    try { const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true }, sessionId); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; } finally { await send("Target.detachFromTarget", { sessionId }).catch(() => {}); } };
  return { send, worker };
}
export const alive = (a) => new Promise((r) => { const s = net.createConnection(a); s.on("connect", () => (s.destroy(), r(true))); s.on("error", () => r(false)); });
export const sockId = (home, ms = 20000) => until(async () => { for (const id of ids(home)) { let a; try { a = addressOf(home, id); } catch { continue; } if (a && (await alive(a))) return id; } }, ms); // (its file may be gone again by the time it is read)
// Ends the small helper the browser started (to see it come back).
export function killHelper(home) {
  if (WIN) execFileSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*host.mjs*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`]);
  else execSync(`pkill -9 -f '${home}/Pilot/host/[h]ost.mjs' || true`);
}
export function wipe(home) { try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch {} }
export function mcp(home, id, server) {
  const p = spawn(process.execPath, [server || path.join(home, "Pilot", "server", "mcp.mjs"), "--email", id], { env: envFor(home) }); let n = 0, err = ""; const w = new Map();
  p.stderr.on("data", (d) => (err += d)); readline.createInterface({ input: p.stdout }).on("line", (l) => { const m = JSON.parse(l); w.get(m.id)?.(m); w.delete(m.id); });
  p.on("close", () => { for (const f of w.values()) f({ error: { message: "server died: " + err.slice(0, 300) } }); w.clear(); });
  const rpc = (method, params) => new Promise((r) => { w.set(++n, r); if (p.exitCode !== null) return r({ error: { message: "server is dead: " + err.slice(0, 200) } }); p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  const raw = async (name, a = {}) => { const m = await rpc("tools/call", { name, arguments: a }); return m.error ? { isError: true, content: [{ type: "text", text: m.error.message }] } : m.result; };
  const call = async (name, a) => { const r = await raw(name, a); const t = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n"); if (r.isError) throw new Error(t); let v; try { v = JSON.parse(t); } catch { v = t; } if (typeof v === "object" && r.content.some((c) => c.type === "image")) v.__img = r.content.find((c) => c.type === "image"); return v; };
  return { p, rpc, raw, call, get err() { return err; }, stop: () => p.kill() };
}
export const results = [];
export async function test(name, fn, ms = 60000) {
  const t = Date.now(); let r;
  try { const v = await Promise.race([fn(), sleep(ms).then(() => { throw new Error("TEST HUNG"); })]); r = ["ok", v]; } catch (e) { r = ["FAIL", String(e.message || e).slice(0, 420)]; }
  results.push([name, ...r]); console.log(`${r[0] === "ok" ? " ok " : "FAIL"} ${name} (${Date.now() - t} ms)${r[1] !== undefined ? "  " + (typeof r[1] === "string" ? r[1] : JSON.stringify(r[1])).slice(0, 420) : ""}`);
}
export const ok = (c, m = "check failed") => { if (!c) throw new Error(m); };
export const fails = async (p, re) => { try { const v = await p; throw Object.assign(new Error("expected a refusal, got " + JSON.stringify(v).slice(0, 200)), { mine: 1 }); } catch (e) { if (e.mine || !re.test(e.message)) throw e; return e.message.slice(0, 90); } };
export async function lab(opts = {}) {
  const st = await sites(); if (SAF) await safariNet(st, SITES); const home = newHome(), inst = install(home); if (!(await until(() => /Waiting for/.test(inst.out), 20000))) throw new Error("installer: " + inst.out);
  const c = await chrome(home, st, opts); const id = await sockId(home); const res = await Promise.race([inst.done, sleep(15000).then(() => ({ code: "timeout", out: inst.out }))]);
  if (!id) { let log = ""; try { log = fs.readFileSync(path.join(runDir(home), "host.log"), "utf8"); } catch {} throw new Error("extension did not connect. " + c.err.slice(-600) + "\nhelper log: " + log); }
  console.log(`${c.version} (${BROWSER}) on ${process.platform}, connected as ${id}, installer ended with ${res.code}`);
  const m = mcp(home, id);
  return { st, home, inst: res, c, id, m, async end() { m.stop(); inst.kill(); await c.kill(); st.stop(); wipe(home); summary(); } };
}
export function summary() { const bad = results.filter((r) => r[1] !== "ok"); console.log(`\n${results.length - bad.length}/${results.length} passed`); process.exit(bad.length ? 1 : 0); }
