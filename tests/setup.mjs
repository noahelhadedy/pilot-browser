// The installer in the situations people will really have.
import { FF, WIN, MAC, BROWSER, SRC, newHome, fakeClaude, install, envFor, sites, chrome, linkManifest, manifestOf, runDir, sockId, test, ok, until, sleep, mcp, wipe, summary } from "./lab.mjs";
import fs from "node:fs"; import net from "node:net"; import path from "node:path"; import { execFileSync, spawnSync, spawn as spawnChild } from "node:child_process";
// Pretends that a profile's extension is connected.
const sock = (h, id) => new Promise((r) => {
  fs.mkdirSync(runDir(h), { recursive: true }); const s = net.createServer((c) => c.on("error", () => {})); const f = path.join(runDir(h), id);
  const pipe = `\\\\.\\pipe\\pilot-test-${Math.random().toString(36).slice(2)}`; if (WIN) fs.writeFileSync(f + ".pipe", pipe);
  s.listen(WIN ? pipe : f + ".sock", () => r(s));
});
const added = (h) => fs.readFileSync(path.join(h, "claude.log"), "utf8").split(/\r?\n/).filter((l) => / add /.test(l));
await test("two profiles with the same name part, a very long one, two browsers", async () => {
  const h = newHome(); const all = ["sam@gmail.com", "sam@work.com", "a.very.long.first.last.name@some-company-name.com", "sam@gmail.com+edge"]; const ss = await Promise.all(all.map((i) => sock(h, i)));
  const r = await install(h).done; ss.forEach((s) => s.close()); const n = added(h).map((l) => l.split(" ")[4]); wipe(h);
  ok(r.code === 0 && new Set(n).size === 4, r.out.slice(-300) + n); ok(n.every((x) => `mcp__${x}__read_network_requests`.length <= 64), n.join()); return n.join(", ");
});
await test("home folder with a space, an accent, Arabic and an ampersand + run twice", async () => {
  const h0 = newHome(), h = path.join(h0, "Zoé نوح & Co"); fakeClaude(h); const s = await sock(h, "j@gmail.com");
  const a = await install(h).done, b = await install(h).done; s.close(); ok(!a.code && !b.code, a.out + b.out);
  const j = JSON.parse(fs.readFileSync(manifestOf(h), "utf8")); ok(fs.existsSync(j.path), j.path);
  // Start the helper the way a browser does and say hello: it must open this profile's connection.
  const p = WIN ? execHello(h, "cmd.exe", ["/d", "/s", "/c", `""${j.path}""`]) : execHello(h, j.path, []); const id = await until(() => fs.existsSync(path.join(runDir(h), WIN ? "t@x.co.pipe" : "t@x.co.sock")) || (BROWSER !== "chrome" && fs.readdirSync(runDir(h)).some((f) => f.startsWith("t@x.co+"))), 8000); p.stdin.end(); await sleep(400); wipe(h0); ok(id, "the helper did not start");
});
function execHello(h, cmd, args) { const p = spawnChild(cmd, args, { env: envFor(h), stdio: ["pipe", "ignore", "inherit"], windowsVerbatimArguments: true }); const b = Buffer.from(JSON.stringify({ type: "hello", email: "t@x.co", version: "test" })), n = Buffer.alloc(4); n.writeUInt32LE(b.length); p.stdin.write(Buffer.concat([n, b])); return p; }
await test("no Node: says so", () => {
  const h = newHome(); const r = WIN ? spawnSync("cmd.exe", ["/d", "/c", path.join(SRC, "install.cmd")], { env: { SystemRoot: process.env.SystemRoot, USERPROFILE: h, PATH: `${process.env.SystemRoot}\\System32` } }) : spawnSync("/bin/bash", [SRC + "/install.sh"], { env: { HOME: h, PATH: fs.existsSync("/usr/bin/node") ? "/nothing" : "/usr/bin:/bin" } });
  wipe(h); ok(r.status === 1 && /Node.js is missing/.test(r.stdout), String(r.stdout) + r.stderr);
});
await test("no claude command: prints what to run", async () => {
  // Only Node on the PATH, so a Claude Code that is really installed here is never touched.
  const h = newHome(); const s = await sock(h, "a@gmail.com"); const n = path.join(h, "n"); fs.mkdirSync(n); if (WIN) fs.copyFileSync(process.execPath, n + "/node.exe"); else fs.symlinkSync(process.execPath, n + "/node");
  const env = envFor(h); for (const k of Object.keys(env)) if (k.toUpperCase() === "PATH") env[k] = WIN ? `${n};${process.env.SystemRoot}\\System32` : `${n}:/usr/bin:/bin`;
  const p = WIN ? spawnChild("cmd.exe", ["/d", "/c", path.join(SRC, "install.cmd")], { env }) : spawnChild("/bin/bash", [SRC + "/install.sh"], { env }); let o = ""; p.stdout.on("data", (d) => (o += d)); await new Promise((r) => p.on("close", r)); s.close(); wipe(h); ok(/claude mcp add -s user pilot-a /.test(o), o.slice(-300));
});
if (!WIN) await test("Node moved after install: another one is found", async () => {
  const h = newHome(); const s = await sock(h, "a@gmail.com"); await install(h).done; s.close(); const f = h + "/Pilot/node.sh"; const v = h + "/.volta/bin"; fs.mkdirSync(v, { recursive: true }); fs.symlinkSync(process.execPath, v + "/node");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(`"${process.execPath}"`, "/gone/node").replace("/opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node", "/gone/a /gone/b")); const out = execFileSync(f, ["-p", "2+2"], { env: envFor(h) }).toString().trim(); wipe(h); ok(out === "4");
});
if (!FF) await test("extension loaded BEFORE the installer ran: connects by itself", async () => {
  const h = newHome(), st = await sites(); if (WIN) try { execFileSync("reg.exe", ["delete", "HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.pilot.bridge", "/f"], { stdio: "ignore" }); } catch {}
  fs.mkdirSync(path.join(h, "Pilot")); fs.cpSync(path.join(SRC, "extension"), path.join(h, "Pilot", "extension"), { recursive: true }); const c = await chrome(h, st); await sleep(12000);
  const i = install(h); await until(() => /Waiting/.test(i.out)); linkManifest(h, c.dir); const t = Date.now(); const id = await sockId(h); const r = await Promise.race([i.done, sleep(8000)]); i.kill(); await c.kill(); st.stop(); wipe(h); ok(id && r?.code === 0, "never connected"); return Date.now() - t + " ms after the install";
}, 90000);
if (!FF) await test("browser restarted: Pilot is still there, old iPhone mode doesn't stick to a new tab", async () => {
  const h = newHome(), st = await sites(); const i = install(h); await until(() => /Waiting/.test(i.out)); let c = await chrome(h, st); const id = await sockId(h); const m = mcp(h, id);
  const t = (await m.call("tabs_create", { url: "https://shop.example/app" })).tabId; await m.call("resize_window", { tabId: t, device: "iphone" }); await sleep(500); await c.kill(); c = await chrome(h, st); await sockId(h); await sleep(1500);
  const s = await c.cdp.worker("chrome.storage.local.get(null)"); const n = await m.call("tabs_create", { url: "https://shop.example/two" }); m.stop(); i.kill(); await c.kill(); st.stop(); wipe(h); ok(!Object.keys(s.views || {}).length, JSON.stringify(s)); ok(n.title === "Second page"); return "same connection works after a restart";
}, 90000);
summary();
