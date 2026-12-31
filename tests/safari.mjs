// The Safari part of the lab. On a test machine (PILOT_LAB_MACHINE=1, GitHub only) it drives the real Safari: the machine's proxy
// is set to the made-up sites and their certificate is trusted. Never do that on your own Mac. PILOT_LAB_BRIDGE: a program that
// stands in for Safari (tests on a desk, without touching the Safari there).
import fs from "node:fs"; import net from "node:net"; import path from "node:path"; import os from "node:os"; import { execFileSync, execSync } from "node:child_process";
import http from "node:http";
const REAL = process.env.PILOT_LAB_MACHINE === "1", STAND_IN = process.env.PILOT_LAB_BRIDGE, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (process.env.PILOT_BROWSER === "safari" && !REAL && !STAND_IN) throw new Error("The Safari tests change settings of the Mac they run on. They are for GitHub's test machines.");
const cp = (a, b) => fs.cpSync(a, b, { recursive: true, filter: (f) => !/\.git$|node_modules/.test(f) });
// The installer runs from a copy with a door into background.js for the tests (see worker).
export function safariCopy(home, src) {
  const dir = path.join(home, "src"); if (fs.existsSync(dir)) return dir; cp(src, dir); const f = path.join(dir, "safari", "safari.mjs"); let s = fs.readFileSync(f, "utf8");
  s += `\nimport labNet from "node:net"; const labSock = path.join(os.homedir(), "lab.sock"); fs.rmSync(labSock, { force: true });
labNet.createServer((c) => { let b = ""; c.on("error", () => {}); c.on("data", async (d) => { b += d; if (!b.endsWith("\\0")) return; let a; try { const code = b.slice(0, -1); let body = "return (" + code + "\\n);"; try { new vm.Script("(async()=>{" + body + "})"); } catch { body = code; } a = { v: await vm.runInContext("(async()=>{" + body + "\\n})()", ctx) }; } catch (e) { a = { e: String(e) }; } c.end(JSON.stringify(a)); }); }).listen(labSock);\n`;
  if (STAND_IN) { const cut = 'spawn("/usr/bin/osascript", ["-l", "JavaScript", path.join(HERE, "bridge.js")]'; if (!s.includes(cut)) throw new Error("bridge line changed"); s = s.replace(cut, `spawn(process.execPath, [${JSON.stringify(STAND_IN)}, path.join(HERE, "bridge.js")]`).replace('await run("/usr/bin/open", ["-g", "-a", "Safari"]);', "").replace("theRun = await safariRun()", 'theRun = "lab"').replace('await run("/usr/sbin/screencapture", ["-x", "-o", "-l", String(t.win), f])', 'await ask("lab", { win: t.win, f })').replace('await run("/usr/sbin/screencapture", ["-x", "-o", "-l", String(w), f])', "0"); }
  fs.writeFileSync(f, s); return dir;
}
let px = null;
// Made-up sites go to the lab, everything else out as usual: the test machine reports its results over the same network.
function proxy(st, sites) {
  const ours = (h) => sites.includes(h) || /\.(invalid|example)$/.test(h);
  const s = http.createServer((q, a) => { const u = new URL(q.url), o = ours(u.hostname) ? { host: "127.0.0.1", port: st.http } : { host: u.hostname, port: u.port || 80 }; const r = http.request({ ...o, method: q.method, path: u.pathname + u.search, headers: q.headers }, (x) => { a.writeHead(x.statusCode, x.headers); x.pipe(a); }); r.on("error", () => a.destroy()); q.pipe(r); });
  s.on("connect", (q, c, head) => { const [h, p] = q.url.split(":"); const t = ours(h) ? net.connect(st.https, "127.0.0.1") : net.connect(+p || 443, h); t.on("connect", () => { c.write("HTTP/1.1 200 OK\r\n\r\n"); t.write(head); t.pipe(c); c.pipe(t); }); t.on("error", () => c.destroy()); c.on("error", () => t.destroy()); });
  s.on("clientError", (e, c) => c.destroy()); return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}
const services = () => execFileSync("networksetup", ["-listallnetworkservices"]).toString().split("\n").slice(1).filter((x) => x && !x.startsWith("*"));
function proxyOff() { if (REAL) for (const s of services()) for (const k of ["-setwebproxystate", "-setsecurewebproxystate"]) try { execFileSync("sudo", ["networksetup", k, s, "off"], { stdio: "ignore" }); } catch {} }
process.on("exit", () => { if (px) proxyOff(); });
export async function safariNet(st, sites) {
  if (px) return; px = await proxy(st, sites); const port = String(px.address().port); fs.writeFileSync(path.join(os.tmpdir(), "pilot-lab-proxy"), port); if (!REAL) return;
  const sh = (...a) => execFileSync("sudo", a, { stdio: "pipe" });
  sh("security", "add-trusted-cert", "-d", "-r", "trustRoot", "-k", "/Library/Keychains/System.keychain", path.join(os.tmpdir(), "pilot-lab-cert.pem"));
  for (const s of services()) { sh("networksetup", "-setwebproxy", s, "127.0.0.1", port); sh("networksetup", "-setsecurewebproxy", s, "127.0.0.1", port); sh("networksetup", "-setproxybypassdomains", s, "localhost", "127.0.0.1"); }
}
export async function safari({ home, st }) {
  const sock = path.join(home, "lab.sock");
  const ask = (code) => new Promise((r, j) => { const c = net.connect(sock); let b = ""; c.on("error", j); c.on("connect", () => c.write(code + "\0")); c.on("data", (d) => (b += d)); c.on("close", () => { try { const a = JSON.parse(b); a.e ? j(new Error(a.e)) : r(a.v); } catch { j(new Error("the Safari program ended")); } }); });
  const pids = () => { try { return execSync(`pgrep -f '${home}/Pilot/safari/[s]afari.mjs'`).toString().trim().split("\n").map(Number); } catch { return []; } };
  return { p: { exitCode: null }, dir: home, version: REAL ? "Safari/" + execFileSync("defaults", ["read", "/Applications/Safari.app/Contents/Info", "CFBundleShortVersionString"]).toString().trim() : "Safari stand-in", cdp: { worker: ask, send: async () => ({}) }, openUserTab: async () => 1,
    get err() { try { return fs.readFileSync(path.join(home, ".cache/pilot/safari.log"), "utf8"); } catch { return "no safari.log"; } },
    async kill() { for (const p of pids()) try { process.kill(p); } catch {} for (let i = 0; i < 40 && pids().length; i++) await sleep(100); for (const p of pids()) try { process.kill(p, 9); } catch {} if (px) { proxyOff(); px.closeAllConnections(); px.close(); px = null; } } };
}
