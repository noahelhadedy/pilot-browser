// Pilot for Safari. Apple only lets signed, paid-for extensions stay in Safari, so there is none here: this program runs Pilot's
// own background.js (the same file as in every other browser) next to Safari and answers what it asks for through macOS
// automation (bridge.js). server/mcp.mjs starts it when Claude needs it; it ends by itself after half an hour without work.
// Each of Claude's tabs is a minimized Safari window of its own: Safari has no lasting tab numbers, only window numbers.
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import vm from "node:vm"; import readline from "node:readline";
import { spawn, execFile } from "node:child_process"; import { fileURLToPath } from "node:url";
import { RUN_DIR, canConnect, makeId } from "../shared/platform.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), APP = path.join(HERE, "..");
const EMAIL = "mac", ID = makeId(EMAIL, "safari");
fs.mkdirSync(RUN_DIR, { recursive: true, mode: 0o700 });
const LOG = path.join(RUN_DIR, "safari.log"); try { if (fs.statSync(LOG).size > 1e6) fs.unlinkSync(LOG); } catch {}
const log = (...a) => fs.appendFileSync(LOG, `${new Date().toISOString()} [${process.pid}] ${a.join(" ")}\n`);
if (!process.argv.includes("--check") && (await canConnect(ID))) process.exit(0); // already running
process.on("uncaughtException", (e) => log("error", e.stack)); process.on("unhandledRejection", (e) => log("rejection", (e && e.stack) || e));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-safari-")); let fileNo = 0; const tmp = (x) => path.join(TMP, `${++fileNo}.${x}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the bridge to Safari ----
// Several of them: a page that hangs keeps its own bridge busy, and the other tabs go on through another one.
const bridges = new Set(), waiting = new Map(); let seq = 0;
const EXPLAIN = [
  [/Allow JavaScript from Apple Events/i, "Safari doesn't let Pilot in yet. Ask the user to open Safari's Settings, Advanced, turn on \"Show features for web developers\", then in the Developer tab turn on \"Allow JavaScript from Apple Events\"."],
  [/not authori[sz]ed|-1743|1743/i, "macOS doesn't let Pilot control Safari yet. Ask the user to open System Settings, Privacy & Security, Automation, and turn on Safari under the app Claude Code runs in."],
];
const explain = (s) => { for (const [re, t] of EXPLAIN) if (re.test(s)) return t; return s; };
function startBridge() {
  const p = spawn("/usr/bin/osascript", ["-l", "JavaScript", path.join(HERE, "bridge.js")], { stdio: ["pipe", "pipe", "pipe"] }); bridges.add(p);
  p.stderr.on("data", (d) => log("bridge", String(d).trim())); p.stdin.on("error", () => {});
  readline.createInterface({ input: p.stdout }).on("line", (l) => { let m; try { m = JSON.parse(l); } catch { return; } const w = waiting.get(m.id); if (!w) return; waiting.delete(m.id); clearTimeout(w.t); m.e !== undefined ? w.no(new Error(explain(m.e))) : w.yes(m.r); });
  p.on("close", () => { bridges.delete(p); for (const [id, w] of waiting) if (w.p === p) { waiting.delete(id); clearTimeout(w.t); w.no(new Error("Safari did not answer: the page may be frozen, or a question from macOS or a message in Safari is waiting. Ask the user to look at the screen.")); } });
  return p;
}
// Scripts for one page stay in order.
function pickBridge(js) {
  const load = new Map([...bridges].map((p) => [p, 0])); for (const w of waiting.values()) { if (js && w.js === js && bridges.has(w.p)) return w.p; load.set(w.p, (load.get(w.p) || 0) + 1); }
  for (const [p, n] of load) if (!n) return p;
  return bridges.size < 6 ? startBridge() : [...load].sort((a, b) => a[1] - b[1])[0][0];
}
function ask(op, args = {}, ms = 20000) {
  const js = op === "js" && args.win, p = pickBridge(js), id = ++seq;
  return new Promise((yes, no) => { waiting.set(id, { yes, no, p, js, t: setTimeout(() => { p.kill("SIGKILL"); }, ms) }); p.stdin.write(JSON.stringify({ id, op, ...args }).replace(/[\u007f-\uffff]/g, (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")) + "\n"); });
}
const stopBridges = () => { for (const p of bridges) p.kill(); };
let opening = Promise.resolve(); const openWindow = (a, ms) => (opening = opening.catch(() => {}).then(() => ask("open", a, ms))); // one at a time: a new window is found by comparing lists

// ---- tabs ----
const WIN = 1; // Claude's window, as background.js sees it: all of Claude's tabs together
const tabs = new Map(); let tabNo = 0, active = 0, wanted = "minimized";
const ev = () => { const f = new Set(); return { addListener: (x) => f.add(x), removeListener: (x) => f.delete(x), emit: (...a) => { for (const x of f) try { const r = x(...a); if (r && r.catch) r.catch((e) => log("listener", e.stack)); } catch (e) { log("listener", e.stack); } } }; };
const E = { created: ev(), updated: ev(), removed: ev(), before: ev(), committed: ev(), completed: ev(), failed: ev(), target: ev(), message: ev(), startup: ev(), installed: ev(), click: ev(), notice: ev() };
const show = (t) => ({ id: t.id, windowId: WIN, index: [...tabs.keys()].indexOf(t.id), url: t.url, title: t.title, status: t.status, active: t.id === active, width: t.w, height: t.h, openerTabId: t.opener });
const need = (id) => { const t = tabs.get(id); if (!t) throw new Error(`No tab with id: ${id}`); return t; };
function gone(t) { if (!tabs.delete(t.id)) return; keep(); if (active === t.id) active = [...tabs.keys()].at(-1) || 0; E.removed.emit(t.id, { windowId: WIN, isWindowClosing: !tabs.size }); }
const LOST = /(can.t get object|invalid index|-1719|-1728)/i;
async function js(t, code, ms) { try { return await ask("js", { win: t.win, code }, ms); } catch (e) { if (LOST.test(e.message)) { if ((await ask("ids")).includes(t.win)) throw new Error("Safari shows a message in this window that somebody has to answer. Ask the user to look at Safari."); gone(t); throw new Error(`No tab with id: ${t.id}`); } throw e; } }

const STATE = `(()=>{const q=window.__pilotQ||[];const n=window.__pilotNav||0;return JSON.stringify({u:location.href,r:document.readyState,o:performance.timeOrigin,t:document.title,w:innerWidth,h:innerHeight,n,q:q.splice(0)})})()`;
const start = (t) => { t.status = "loading"; t.startedAt = Date.now(); E.before.emit({ tabId: t.id, frameId: 0, url: t.url }); };
// What changed in the page since the last look? Safari tells nobody, so Pilot looks after every action and while a page loads.
function look(t) { return (t.looking = t.looking || lookNow(t).finally(() => { t.looking = null; })); }
async function lookNow(t) {
  const raw = await js(t, STATE).catch((e) => { if (/No tab with id|Safari/.test(e.message)) throw e; return null; });
  if (raw === null || raw === undefined) {
    // No script runs here: the page is on its way, or it is Safari's own error page.
    const i = await ask("info", { win: t.win }); t.title = i.title || t.title;
    if (t.status === "loading" && Date.now() - t.startedAt > 1500 && !(await js(t, "1").catch(() => null))) fail(t, i.title || "no page"); return t;
  }
  const s = JSON.parse(raw); const fresh = t.origin !== undefined && s.o !== t.origin;
  if (s.n && s.n !== t.navSeen && !fresh && t.status !== "loading") { t.navSeen = s.n; start(t); }
  if (/^safari-resource:/.test(s.u)) { t.origin = s.o; t.title = s.t; if (t.status === "loading") fail(t, s.t); return t; }
  const url = s.u; Object.assign(t, { title: s.t, w: s.w, h: s.h });
  // A page asked for earlier that only arrives now (its time is older than the current request) is not the one that was asked for.
  if (t.asked && (fresh || t.origin === undefined) && (s.o < t.startedAt - 100 || (s.u === "about:blank" && t.url !== "about:blank"))) { t.origin = s.o; return t; }
  if (fresh || t.origin === undefined) {
    if (t.status !== "loading") start(t); t.origin = s.o; t.url = url; t.navSeen = 0; t.landed = true;
    E.committed.emit({ tabId: t.id, frameId: 0, url }); E.updated.emit(t.id, { status: "loading", url }, show(t));
  } else if (url !== t.url && t.status !== "loading") { t.url = url; E.updated.emit(t.id, { url }, show(t)); }
  if (t.status === "loading" && t.landed && s.r === "complete") { t.status = "complete"; t.landed = false; t.url = url; E.completed.emit({ tabId: t.id, frameId: 0, url }); E.updated.emit(t.id, { status: "complete" }, show(t)); }
  // It started to leave but stayed (a download, or an answer without a page).
  else if (t.status === "loading" && !t.landed && !t.asked && Date.now() - t.startedAt > 4000 && s.r === "complete") { t.status = "complete"; E.completed.emit({ tabId: t.id, frameId: 0, url }); }
  for (const m of s.q) E.message.emit(m, { tab: show(t) });
  return t;
}
function fail(t, why) { t.status = "complete"; t.landed = false; E.failed.emit({ tabId: t.id, frameId: 0, url: t.url, error: why }); E.completed.emit({ tabId: t.id, frameId: 0, url: t.url }); }
let busyUntil = 0; (async () => { for (;;) { await sleep(120); if (Date.now() > busyUntil) continue; for (const t of [...tabs.values()]) await look(t).catch(() => {}); } })();

async function open(url, opener) {
  const n = tabs.size; const win = await openWindow({ url: "about:blank", bounds: { x: 80 + n * 24, y: 60 + n * 24, width: 1280, height: 900 } });
  const later = !!url && url !== "about:blank"; // already on its way, so nobody reads the empty page before it
  const t = { id: ++tabNo, win, url: later ? url : "about:blank", title: "", status: later ? "loading" : "complete", asked: later, startedAt: Date.now(), w: 1280, h: 820, opener }; tabs.set(t.id, t); active = t.id; keep();
  for (let i = 0; i < 20 && t.origin === undefined; i++) { const raw = await js(t, STATE).catch((e) => { if (/Pilot/.test(e.message)) throw e; }); if (raw) { const s = JSON.parse(raw); if (s.u === "about:blank" || i > 8) Object.assign(t, { origin: s.o, w: s.w, h: s.h }); } if (t.origin === undefined) await sleep(50); }
  if (wanted === "minimized") await ask("minimize", { win, on: true });
  E.created.emit(show(t)); if (url && url !== "about:blank") await go(t, url); return t;
}
async function go(t, url) { t.url = url; t.asked = true; t.landed = false; start(t); await ask("go", { win: t.win, url }); if (url === "about:blank" && t.origin !== undefined) await sleep(60); setTimeout(() => { t.asked = false; }, 30000).unref(); }

// After a click or a key: has the page begun to leave? (Links and forms take a moment; settle() in background.js waits for the rest.)
async function acted(id) { for (const ms of [30, 60, 150, 250]) { await sleep(ms); const t = tabs.get(id); if (!t) return; await look(t).catch(() => {}); if (t.status === "loading") return; if (await js(t, "window.__pilotStay?(delete window.__pilotStay,1):0").catch(() => 0)) throw new Error('The page asked "Leave site? Changes you made may not be saved." so Claude stayed on it. If the unsaved input is yours or the user agreed to lose it, open the link\'s address with navigate and force: true.'); if (ms === 60 && !(await js(t, "window.__pilotGo&&Date.now()-window.__pilotGo<1500?1:0").catch(() => 1))) return; } }

// ---- code in the page ----
// Functions from background.js and firefox.js run in the page's top document or, for a frame of the same site, inside it.
// (_p names: `with` lets a page's own names, such as an element with the id "f", hide ours.)
// Frames of other sites are closed to scripts in Safari: they are listed with their address, and nothing can be read or typed there.
const FRAMES = `const F=window.__pilotF||(Object.defineProperty(window,"__pilotF",{value:{n:0,m:new WeakMap()}}),window.__pilotF);
const idOf=(el)=>{let i=F.m.get(el);if(!i){i=++F.n;F.m.set(el,i)}return i};
const all=[];const walk=(w,id,parent)=>{all.push({w,id,parent,url:w.location.href});const els=[...w.document.querySelectorAll("iframe,frame")];
for(let i=0;i<w.length;i++){try{const e=w[i].frameElement;if(e&&!els.includes(e))els.push(e)}catch{}}
for(const el of els){const k=idOf(el);let d=null;try{d=el.contentDocument}catch{}if(d&&el.contentWindow)walk(el.contentWindow,k,id);else if(el.isConnected)all.push({w:null,id:k,parent:id,url:el.src||"about:blank"})}};walk(window,0,-1);`;
const LISTFRAMES = `(()=>{${FRAMES}return JSON.stringify(all.map(({id,parent,url})=>({frameId:id,parentFrameId:parent,url})))})()`;
const CLOSED = "Safari doesn't let Pilot into a frame from another site";
let calls = 0;
// Asked for, but nothing of it has arrived: what is there now is still the page before it.
async function arrived(t) { for (const end = Date.now() + 10000; t.asked && t.status === "loading" && !t.landed && Date.now() < end; ) { await sleep(60); await look(t).catch(() => {}); } }
async function execute({ target, func, args = [] }) {
  const t = need(target.tabId), key = "k" + ++calls; await arrived(t); busyUntil = Date.now() + 5000;
  const code = `(()=>{${FRAMES}const only=${JSON.stringify(target.allFrames ? null : target.frameIds || [0])};const A=${JSON.stringify(args).replace(/\u2028|\u2029/g, " ")};
const ext={runtime:{getFrameId:(el)=>el&&/^I?FRAME$/.test(el.tagName)?idOf(el):-1,sendMessage:async(m)=>{(window.__pilotQ=window.__pilotQ||[]).push(m)}},dom:{openOrClosedShadowRoot:(e)=>e.shadowRoot}};
const out=[];const jobs=[];for(const f of all){if(only&&!only.includes(f.id))continue;const o={frameId:f.id};if(!f.w){if(only){o.error=${JSON.stringify(CLOSED)};out.push(o)}continue}out.push(o);
try{const _pw=f.w,_pe=ext;let _pf;with(_pw){_pf=(function(chrome,browser,self,mozInnerScreenX,mozInnerScreenY){return (${func.toString()}
)})(_pe,_pe,_pw,_pw.screenX,_pw.screenY)}const r=_pf.apply(null,JSON.parse(JSON.stringify(A)));
if(r&&typeof r.then==="function")jobs.push(r.then((v)=>{o.result=v},(e)=>{o.error=String(e&&e.message||e)}));else o.result=r}catch(e){o.error=String(e&&e.message||e)}}
if(!jobs.length)return JSON.stringify({out});const R=window.__pilotR=window.__pilotR||{};Promise.all(jobs).then(()=>{R.${key}={out}});return JSON.stringify({wait:1})})()`;
  let raw = await js(t, code); if (raw === null || raw === undefined) throw new Error("could not run in this page");
  let r = JSON.parse(raw);
  for (let ms = 15; r.wait; ms = Math.min(150, ms * 1.5)) {
    await sleep(ms); raw = await js(t, `(()=>{const R=window.__pilotR;if(!R)return '{"lost":1}';const v=R.${key};if(!v)return '{"wait":1}';delete R.${key};return JSON.stringify(v)})()`);
    if (raw === null || raw === undefined) throw new Error("the page changed while Pilot was working in it"); r = JSON.parse(raw); if (r.lost) throw new Error("the page changed while Pilot was working in it");
  }
  if (!target.allFrames && !r.out.length) throw new Error(`No frame with id ${target.frameIds} in tab ${t.id}`);
  await look(t).catch(() => {});
  return r.out.map((o) => (o.error !== undefined ? { frameId: o.frameId, error: { message: o.error } } : o));
}
// An expression from Claude goes into the script itself, so a site that forbids eval doesn't matter. Which form parses?
const parses = (s) => { try { new vm.Script(`(async()=>{${s}\n})`); return true; } catch { return false; } };
async function evaluate(tabId, code) {
  let body = `return (${code}\n);`;
  if (!parses(body)) { const c = code.trimEnd().replace(/;$/, ""), cut = Math.max(c.lastIndexOf(";"), c.lastIndexOf("\n")); body = `${code.slice(0, cut + 1)}\nreturn (${c.slice(cut + 1)}\n);`; if (!parses(body)) body = code; }
  if (!parses(body)) { let m = "SyntaxError"; try { new vm.Script(code); } catch (e) { m = `SyntaxError: ${e.message}`; } return { error: m }; }
  const show = `(v)=>{if(v===undefined)return{type:"undefined"};if(typeof v==="function"||typeof v==="symbol")return{type:typeof v,description:String(v)};if(typeof v==="bigint")return{type:"bigint",description:v+"n"};
if(v&&v.nodeType)return{type:"object",subtype:"node",description:v.nodeType===1?v.tagName.toLowerCase()+(v.id?"#"+v.id:"")+[...v.classList].map((c)=>"."+c).join(""):v.nodeName};try{const s=JSON.stringify(v);return s===undefined?{type:"undefined"}:{type:typeof v,value:JSON.parse(s)}}catch{return{type:"object",description:String(v)}}}`;
  const [r] = await execute({ target: { tabId }, func: { toString: () => `async()=>{const show=${show};try{return show(await (async()=>{${body}\n})())}catch(e){return{error:e&&e.name?e.name+": "+e.message:String(e)}}}` } });
  if (r.error) throw new Error(r.error.message); return r.result;
}

// ---- pictures ----
const size = (b) => { if (b[0] === 0x89) return [b.readUInt32BE(16), b.readUInt32BE(20)]; for (let i = 2; i < b.length; ) { const m = b[i + 1], l = b.readUInt16BE(i + 2); if (m >= 0xc0 && m <= 0xc3) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + l; } return [0, 0]; };
class Bitmap { constructor(b) { this.buf = b; [this.width, this.height] = size(b); } }
class OffscreenCanvas {
  constructor(w, h) { this.width = w; this.height = h; }
  getContext() { return { drawImage: (...a) => { this.last = a; } }; }
  async convertToBlob({ type = "image/png", quality } = {}) {
    const [b, ...n] = this.last, r = n.length === 8 ? n.slice(0, 4) : [0, 0, b.width, b.height], from = tmp("img"), to = tmp("out"); fs.writeFileSync(from, b.buf);
    await ask("draw", { from, to, x: r[0], y: r[1], w: r[2], h: r[3], W: Math.round(this.width), H: Math.round(this.height), type: type === "image/jpeg" ? "jpeg" : "png", quality });
    const d = fs.readFileSync(to); fs.rmSync(from); fs.rmSync(to); return new Blob([d], { type });
  }
}
const run = (cmd, args) => new Promise((yes) => execFile(cmd, args, { timeout: 15000 }, (e, out, err) => yes(e ? String(err || e.message) : "")));
// The page part of the window, in the window's own pixels.
async function screen(t) {
  const f = tmp("png"); const err = await run("/usr/sbin/screencapture", ["-x", "-o", "-l", String(t.win), f]);
  if (!fs.existsSync(f)) throw new Error(`macOS doesn't let Pilot take pictures yet. Ask the user to open System Settings, Privacy & Security, Screen & System Audio Recording, turn on the app Claude Code runs in, and open that app again. Reading and clicking work without it. ${err.trim()}`);
  const b = fs.readFileSync(f), [W, H] = size(b), i = await ask("state", { win: t.win }), k = W / i.bounds.width; await look(t);
  return { file: f, k, x: Math.max(0, W - Math.round(t.w * k)), y: Math.max(0, H - Math.round(t.h * k)), w: Math.min(W, Math.round(t.w * k)), h: Math.min(H, Math.round(t.h * k)) };
}
async function picture(id, p) {
  const t = need(id), type = p.format === "jpeg" ? "jpeg" : "png", out = tmp("pic"); const where = await js(t, "JSON.stringify([scrollX,scrollY,innerWidth,innerHeight])"); if (!where) throw new Error("Safari shows no page here, so there is nothing to take a picture of"); const at = JSON.parse(where);
  const c = p.clip || { x: at[0], y: at[1], width: at[2], height: at[3], scale: 1 }, junk = [];
  const inside = c.y >= at[1] - 1 && c.y + c.height <= at[1] + at[3] + 1 && c.x >= at[0] - 1 && c.x + c.width <= at[0] + at[2] + 1;
  if (inside) { const s = await screen(t), z = p.clip ? c.scale || 1 : 1; junk.push(s.file); await ask("draw", { from: s.file, to: out, x: s.x + (c.x - at[0]) * s.k, y: s.y + (c.y - at[1]) * s.k, w: c.width * s.k, h: c.height * s.k, W: Math.max(1, Math.round(c.width * s.k * z)), H: Math.max(1, Math.round(c.height * s.k * z)), type, quality: 0.88 }); }
  else {
    // Taller than the window: scroll through it and put the pieces under each other.
    const parts = []; let W = 0, H = 0, kk = 1;
    try {
      for (let y = 0; y < c.height; ) {
        const [sx, sy] = JSON.parse(await js(t, `scrollTo({left:${c.x},top:${c.y + y},behavior:"instant"});JSON.stringify([scrollX,scrollY])`)); await sleep(180);
        const s = await screen(t); junk.push(s.file); kk = s.k * (c.scale || 1); const top = c.y + y - sy, h = Math.min(at[3] - top, c.height - y), part = tmp("png"); if (h <= 0) break; junk.push(part);
        W = Math.max(1, Math.round(Math.min(c.width, at[2]) * kk)); const hh = Math.round((y + h) * kk) - Math.round(y * kk);
        await ask("draw", { from: s.file, to: part, x: s.x + (c.x - sx) * s.k, y: s.y + top * s.k, w: Math.min(c.width, at[2]) * s.k, h: h * s.k, W, H: Math.max(1, hh), type: "png" }); parts.push({ file: part, y: Math.round(y * kk) }); y += h; H = Math.round(y * kk);
      }
      await ask("stack", { parts, to: out, W, H, type, quality: 0.88 });
    } finally { await js(t, `scrollTo({left:${at[0]},top:${at[1]},behavior:"instant"});1`).catch(() => {}); }
  }
  const d = fs.readFileSync(out).toString("base64"); for (const f of [out, ...junk]) fs.rmSync(f, { force: true }); return { data: d };
}

// ---- what background.js expects from a browser ----
// Claude's windows, for a restart of this program. Window numbers are only good for the same run of Safari: another run could
// give them to the user's own windows, so then the list is dropped.
const safariRun = async () => new Promise((yes) => execFile("/bin/ps", ["-axo", "pid=,lstart=,comm="], (e, out) => yes(((String(out).split("\n").find((l) => /Safari\.app\/Contents\/MacOS\/Safari$/.test(l)) || "").trim()))));
let theRun = ""; const keep = () => { store.mine = { run: theRun, no: tabNo, tabs: [...tabs.values()].map((t) => [t.id, t.win, t.url]) }; save(); };
async function takeBack() {
  theRun = await safariRun(); const m = store.mine; if (!m) return; tabNo = m.no || 0; if (!theRun || m.run !== theRun) return;
  for (const [id, win, url] of m.tabs) { const i = await ask("info", { win }).catch(() => null); if (!i) continue; const t = { id, win, url, title: i.title, status: "complete", w: 1280, h: 820 }; tabs.set(id, t); active = id; const raw = await js(t, STATE).catch(() => null); if (raw) { const s = JSON.parse(raw); Object.assign(t, { url: s.u, origin: s.o, w: s.w, h: s.h }); } }
}
const STORE = path.join(RUN_DIR, "safari.json"); let store = {}; try { store = JSON.parse(fs.readFileSync(STORE, "utf8")); } catch {} store.fallbackId = EMAIL;
const save = () => fs.writeFileSync(STORE, JSON.stringify(store), { mode: 0o600 });
const pick = (k) => (k == null ? { ...store } : Object.fromEntries((Array.isArray(k) ? k : typeof k === "object" ? Object.keys(k) : [k]).filter((x) => x in store).map((x) => [x, structuredClone(store[x])])));
const winInfo = async () => { const t = tabs.get(active); const i = t && (await ask("state", { win: t.win })); return { id: WIN, type: "normal", focused: false, state: i && !i.minimized ? "normal" : "minimized", width: i ? i.bounds.width : 1280, height: i ? i.bounds.height : 900 }; };
const notices = new Set();
const isWin = (id) => { if (id !== WIN || !tabs.size) throw new Error(`No window with id: ${id}`); };
const browser = {
  browserAction: { onClicked: E.click, setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle() {} },
  // Not clickable here, so the page comes up (behind what the user is doing) together with the message.
  notifications: { onClicked: E.notice, clear: async (id) => notices.delete(id), getAll: async () => Object.fromEntries([...notices].map((x) => [x, true])), create: async (id, o) => { notices.add(id); const q = (s) => JSON.stringify(String(s).slice(0, 300)); await run("/usr/bin/osascript", ["-e", `display notification ${q(o.message.replace("click here to open the page, then sign in", "the page is open in Safari, sign in there"))} with title ${q(o.title)}`]); const t = tabs.get(Number(String(id).split(":")[1])); if (t) { wanted = "normal"; await ask("minimize", { win: t.win, on: false }); } return id; } },
  storage: { local: { get: async (k) => pick(k), set: async (o) => { Object.assign(store, structuredClone(o)); save(); }, remove: async (k) => { for (const x of [].concat(k)) delete store[x]; save(); } } },
  runtime: { onStartup: E.startup, onInstalled: E.installed, onMessage: E.message, getManifest: () => JSON.parse(fs.readFileSync(path.join(APP, "extension", "manifest.json"), "utf8")), getURL: (f) => "file://" + path.join(APP, "extension", f), getFrameId: () => -1, reload: () => quit(true), connectNative },
  windows: {
    getAll: async () => (tabs.size ? [await winInfo()] : []), get: async (id) => { isWin(id); return winInfo(); },
    create: async (o) => { wanted = o.state === "normal" ? "normal" : "minimized"; const t = await open(o.url); return { ...(await winInfo()), tabs: [show(t)] }; },
    update: async (id, o) => { isWin(id); const t = need(active); if (o.width || o.height) { const i = await ask("state", { win: t.win }); await ask("bounds", { win: t.win, bounds: { ...i.bounds, width: o.width || i.bounds.width, height: o.height || i.bounds.height } }); }
      if (o.state) { wanted = o.state; if (o.state === "minimized") for (const x of tabs.values()) await ask("minimize", { win: x.win, on: true }).catch(() => {}); else if (!o.focused) await ask("minimize", { win: t.win, on: false }); } if (o.focused) await ask("front", { win: t.win }); return winInfo(); },
    remove: async (id) => { isWin(id); await browser.tabs.remove([...tabs.keys()]); },
  },
  tabs: {
    onActivated: ev(), onCreated: E.created, onUpdated: E.updated, onRemoved: E.removed,
    get: async (id) => { const t = need(id); busyUntil = Date.now() + 5000; await look(t); return show(need(id)); },
    query: async (q = {}) => [...tabs.values()].map(show).filter((t) => (q.windowId === undefined || q.windowId === WIN) && (q.active === undefined || q.active === t.active)),
    create: async (o) => show(await open(o.url, o.openerTabId)),
    update: async (id, o) => { const t = need(id); if (o.active) active = id; if (o.url) await go(t, o.url); return show(t); },
    move: async (id) => show(need(id)), remove: async (ids) => { for (const id of [].concat(ids)) { const t = tabs.get(id); if (t) { await ask("close", { win: t.win }).catch(() => {}); gone(t); } } },
    goBack: async (id) => { const t = need(id); await js(t, "history.back();1"); await look(t).catch(() => {}); }, goForward: async (id) => { const t = need(id); await js(t, "history.forward();1"); await look(t).catch(() => {}); },
  },
  scripting: { executeScript: execute },
  webNavigation: { onBeforeNavigate: E.before, onCommitted: E.committed, onCompleted: E.completed, onErrorOccurred: E.failed, onCreatedNavigationTarget: E.target,
    getAllFrames: async ({ tabId }) => JSON.parse((await js(need(tabId), LISTFRAMES)) || "[]"), getFrame: async ({ tabId, frameId }) => (await browser.webNavigation.getAllFrames({ tabId })).find((f) => f.frameId === frameId) || null },
};

// The same helper program as for the other browsers, on a pipe instead of started by the browser.
let host = null;
function connectNative() {
  const onMessage = ev(), onDisconnect = ev(); const p = (host = spawn(process.execPath, [path.join(APP, "host", "host.mjs"), "--browser", "safari"], { stdio: ["pipe", "pipe", "ignore"] })); let buf = Buffer.alloc(0); p.stdin.on("error", () => {});
  p.stdout.on("data", (d) => { buf = Buffer.concat([buf, d]); while (buf.length >= 4) { const n = buf.readUInt32LE(0); if (buf.length < 4 + n) break; const m = JSON.parse(buf.subarray(4, 4 + n).toString()); buf = buf.subarray(4 + n); lastCall = Date.now(); onMessage.emit(m); } });
  p.on("close", () => onDisconnect.emit());
  return { onMessage, onDisconnect, postMessage: (m) => { const b = Buffer.from(JSON.stringify(m)), h = Buffer.alloc(4); h.writeUInt32LE(b.length); p.stdin.write(Buffer.concat([h, b])); }, disconnect: () => p.kill() };
}
let lastCall = Date.now(); setInterval(() => { if (Date.now() - lastCall > 35 * 60000) quit(); }, 60000);
async function quit(again) { if (!again) for (const t of tabs.values()) await ask("close", { win: t.win }, 3000).catch(() => {}); try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} stopBridges(); if (host) { const h = host; await new Promise((r) => { h.on("close", r); h.kill(); setTimeout(r, 2000); }); } if (again) spawn(process.execPath, [fileURLToPath(import.meta.url)], { detached: true, stdio: "ignore" }).unref(); process.exit(0); }
process.on("SIGTERM", () => quit()); process.on("SIGINT", () => quit());

// Safari itself: opened in the background when it is closed.
await run("/usr/bin/open", ["-g", "-a", "Safari"]);
// --check (the installer): may Pilot run a script and take a picture? One line of JSON, then the end.
if (process.argv.includes("--check")) {
  const r = { script: null, picture: null }; let w = null;
  try { w = await openWindow({ url: "about:blank" }, 110000); await sleep(300); await ask("minimize", { win: w, on: true }); r.script = (await ask("js", { win: w, code: "String(1+1)" })) === "2" || "no answer"; } catch (e) { r.script = e.message; }
  if (w) { const f = tmp("png"); await run("/usr/sbin/screencapture", ["-x", "-o", "-l", String(w), f]); r.picture = fs.existsSync(f); await ask("close", { win: w }).catch(() => {}); }
  console.log(JSON.stringify(r)); fs.rmSync(TMP, { recursive: true, force: true }); stopBridges(); process.exit(0);
}
await takeBack();
const ctx = vm.createContext({ browser, console, navigator: { userAgent: "Macintosh; Mac OS X Safari/ PilotSafari", language: "en" }, crypto, fetch, Blob, URL, URLSearchParams, TextEncoder, TextDecoder, atob, btoa, setTimeout, clearTimeout, setInterval, clearInterval, structuredClone, performance, queueMicrotask, MessageChannel, AbortController, Event, EventTarget, createImageBitmap: async (b) => new Bitmap(Buffer.from(await b.arrayBuffer())), OffscreenCanvas, PILOT_SAFARI: { evaluate, picture, acted } });
ctx.self = ctx; ctx.globalThis = ctx;
try { for (const f of ["extension-firefox/firefox.js", "extension/background.js"]) vm.runInContext(fs.readFileSync(path.join(APP, f), "utf8"), ctx, { filename: f }); } catch (e) { log("could not start", e.stack); quit(); }
if (tabs.size) E.installed.emit({ reason: "update" }); else E.startup.emit(); // Claude's windows are still there after a restart of this program
log("started");
