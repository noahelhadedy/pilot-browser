// The Firefox half of the lab: starts a real Firefox with an empty profile and talks to it over Marionette, the test
// connection that is built into Firefox. Same shape as the Chromium one in lab.mjs.
import fs from "node:fs"; import net from "node:net"; import http from "node:http"; import path from "node:path"; import { spawn } from "node:child_process";
const UUID = "5b1c9c0e-1d5f-4d0a-9d57-3a1f0c5e7b11", ID = "pilot@pilot-browser";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
// Sends every made-up site to the fake ones.
export function proxy(st) {
  const s = http.createServer((q, a) => { const u = new URL(q.url); const r = http.request({ host: "127.0.0.1", port: st.http, method: q.method, path: u.pathname + u.search, headers: q.headers }, (x) => { a.writeHead(x.statusCode, x.headers); x.pipe(a); }); r.on("error", () => a.destroy()); q.pipe(r); });
  s.on("connect", (q, c, head) => { const t = net.connect(st.https, "127.0.0.1", () => { c.write("HTTP/1.1 200 OK\r\n\r\n"); t.write(head); t.pipe(c); c.pipe(t); }); t.on("error", () => c.destroy()); c.on("error", () => t.destroy()); });
  s.on("clientError", (e, c) => c.destroy());
  return new Promise((r) => s.listen(0, "127.0.0.1", () => r(s)));
}
function marionette(port) {
  return new Promise((res, rej) => {
    const s = net.connect(port, "127.0.0.1"); let buf = Buffer.alloc(0), n = 0, hello = false; const w = new Map();
    s.on("error", rej); s.on("close", () => { for (const f of w.values()) f[1](new Error("Firefox closed")); w.clear(); });
    const send = (name, p = {}) => new Promise((r, j) => { w.set(++n, [r, j]); const b = Buffer.from(JSON.stringify([0, n, name, p])); s.write(b.length + ":"); s.write(b); });
    s.on("data", (d) => { buf = Buffer.concat([buf, d]); for (;;) { const i = buf.indexOf(58); if (i < 0) return; const len = +buf.subarray(0, i); if (buf.length < i + 1 + len) return; const m = JSON.parse(buf.subarray(i + 1, i + 1 + len)); buf = buf.subarray(i + 1 + len); if (!hello) { hello = true; res({ send, end: () => s.destroy() }); continue; } const f = w.get(m[1]); if (f) { w.delete(m[1]); m[2] ? f[1](new Error(m[2].message)) : f[0](m[3]); } } });
  });
}
export async function firefox({ exe, home, env, dir, st, headed, ext }) {
  const port = await freePort(), px = await proxy(st); fs.mkdirSync(dir, { recursive: true });
  const pref = { "marionette.port": port, "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": px.address().port, "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": px.address().port, "network.proxy.no_proxies_on": "localhost, 127.0.0.1",
    "extensions.webextensions.uuids": JSON.stringify({ [ID]: UUID }), "browser.shell.checkDefaultBrowser": false, "browser.startup.page": 0, "browser.startup.homepage": "about:blank", "browser.aboutwelcome.enabled": false, "datareporting.policy.dataSubmissionEnabled": false, "toolkit.telemetry.reportingpolicy.firstRun": false, "termsofuse.bypassNotification": true, "browser.tabs.warnOnClose": false,
    "app.update.enabled": false, "browser.download.folderList": 2, "browser.download.dir": path.join(home, "Downloads"), "dom.security.https_only_mode": false, "dom.security.https_first": false, "browser.sessionstore.resume_from_crash": false, "network.captive-portal-service.enabled": false, "network.connectivity-service.enabled": false };
  fs.writeFileSync(path.join(dir, "user.js"), Object.entries(pref).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join("\n"));
  let err = ""; const p = spawn(exe, ["-profile", dir, "-no-remote", "-marionette", ...(headed ? [] : ["-headless"]), "about:blank"], { env: { ...env, CFFIXED_USER_HOME: home, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1", MOZ_CRASHREPORTER_DISABLE: "1" }, stdio: ["ignore", "pipe", "pipe"] });
  p.stderr.on("data", (d) => (err += d)); p.stdout.on("data", (d) => (err += d)); p.on("error", (e) => (err += e));
  let m; for (let i = 0; i < 150 && !m; i++) { m = await marionette(port).catch(() => null); if (!m) await sleep(200); } if (!m) throw new Error("Firefox did not start: " + err.slice(-800));
  const caps = (await m.send("WebDriver:NewSession", { acceptInsecureCerts: true, unhandledPromptBehavior: "ignore" })).capabilities;
  let page = null, openPage;
  if (ext) {
    // A page of the extension's own, only in this test copy: the way into its background code.
    const from = path.join(home, "Pilot", "extension-firefox"); fs.writeFileSync(path.join(from, "lab.html"), "<!doctype html><title>lab</title>");
    const r = await m.send("Addon:Install", { path: from, temporary: true }); if ((r.value ?? r) !== ID) throw new Error("wrong add-on id " + JSON.stringify(r));
    openPage = async () => { page = null; const before = (await m.send("WebDriver:GetWindowHandles")); await m.send("Marionette:SetContext", { value: "chrome" });
    await m.send("WebDriver:ExecuteScript", { script: `const w = Services.wm.getEnumerator("navigator:browser").getNext(); w.gBrowser.addTab("moz-extension://${UUID}/lab.html", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });`, args: [] }); await m.send("Marionette:SetContext", { value: "content" });
    for (let i = 0; i < 50 && !page; i++) { await sleep(100); for (const h of await m.send("WebDriver:GetWindowHandles")) if (!before.includes(h)) { await m.send("WebDriver:SwitchToWindow", { handle: h, focus: false }); if (/lab\.html/.test((await m.send("WebDriver:GetCurrentURL")).value)) page = h; } }
    if (!page) throw new Error("the lab page did not open"); };
    await openPage();
    await m.send("WebDriver:SetTimeouts", { script: 60000 });
  }
  let q = Promise.resolve();
  const worker = (expr) => (q = q.catch(() => {}).then(async () => {
    let code = `return (${expr});`; try { new Function(code); } catch { code = expr; }
    const script = `const cb = arguments[arguments.length - 1]; (async () => { const bg = window.wrappedJSObject.browser.extension.getBackgroundPage(); const v = await (function () { with (bg) { ${code} } })(); return v === undefined ? null : JSON.stringify(v); })().then((v) => cb({ v }), (e) => cb({ e: String(e) }));`;
    // An extension reload closes its pages: open the lab page again then.
    const go = () => m.send("WebDriver:ExecuteAsyncScript", { script, args: [], sandbox: "default", newSandbox: true });
    const r = (await go().catch(async (e) => { if (!/discarded|no such window|closed/i.test(e.message)) throw e; await openPage(); return go(); })).value;
    if (r.e) throw new Error(r.e); return r.v == null ? undefined : JSON.parse(r.v);
  }));
  return { p, dir, version: "Firefox/" + caps.browserVersion, get err() { return err; }, cdp: { worker, send: async () => ({}) },
    openUserTab: (url) => worker(`browser.windows.create({ url: ${JSON.stringify(url)} }).then(() => 1)`),
    async kill() { m.end(); p.kill(); await Promise.race([new Promise((r) => (p.exitCode !== null || p.signalCode ? r() : p.on("close", r))), sleep(6000)]); if (p.exitCode === null && !p.signalCode) p.kill("SIGKILL"); px.closeAllConnections(); px.close(); await sleep(300); } };
}
