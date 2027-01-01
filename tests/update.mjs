// install --update and the daily question to GitHub, against a stand-in for GitHub on this machine.
import { FF, WIN, BROWSER, SRC, newHome, install, envFor, sites, chrome, linkManifest, runDir, sockId, test, ok, until, sleep, mcp, wipe, summary } from "./lab.mjs";
import fs from "node:fs"; import http from "node:http"; import os from "node:os"; import path from "node:path"; import { spawn, spawnSync } from "node:child_process";
const hits = []; let now = "0.0.1", file = null, slow = 0; const now0 = JSON.parse(fs.readFileSync(path.join(SRC, "extension", "manifest.json"), "utf8")).version;
const hub = http.createServer(async (q, r) => {
  hits.push({ url: q.url, agent: q.headers["user-agent"], cookie: q.headers.cookie }); await sleep(slow);
  if (q.url === "/releases/latest") return r.writeHead(302, { location: `http://x/noah/pilot/releases/tag/v${now}` }).end();
  if (file && q.url === `/archive/refs/tags/v${now}.tar.gz`) return r.end(file); r.writeHead(404).end();
}); await new Promise((r) => hub.listen(0, "127.0.0.1", r)); process.env.PILOT_UPDATE_URL = `http://127.0.0.1:${hub.address().port}`;
const TAR = WIN ? path.join(process.env.SystemRoot, "System32", "tar.exe") : "tar";
// A release that says it is `v` and has one more file in it, packed the way GitHub does.
function pack(v) {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "prel-")), d = path.join(t, "pilot-browser-" + v); fs.mkdirSync(d);
  for (const f of ["extension", "extension-firefox", "safari", "host", "server", "shared", "install.mjs", "install.sh", "install.cmd", "README.md", "LICENSE"]) fs.cpSync(path.join(SRC, f), path.join(d, f), { recursive: true });
  for (const f of ["extension", "extension-firefox"]) { const m = path.join(d, f, "manifest.json"); fs.writeFileSync(m, fs.readFileSync(m, "utf8").replace(`"version": "${now0}"`, `"version": "${v}"`)); }
  const b = path.join(d, "extension", "background.js"); fs.writeFileSync(b, fs.readFileSync(b, "utf8").replace(/const CODE_STAMP = "[^"]+"/, `const CODE_STAMP = "${v}"`)); fs.writeFileSync(path.join(d, "shared", "new-file.txt"), v);
  spawnSync(TAR, ["-czf", "r.tar.gz", path.basename(d)], { cwd: t }); const out = fs.readFileSync(path.join(t, "r.tar.gz")); wipe(t); return out;
}
const update = (h) => new Promise((r) => { const p = WIN ? spawn("cmd.exe", ["/d", "/s", "/c", `""${path.join(h, "Pilot", "install.cmd")}" --update"`], { env: envFor(h), windowsVerbatimArguments: true }) : spawn("bash", [path.join(h, "Pilot", "install.sh"), "--update"], { env: envFor(h) }); let out = ""; p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("close", (code) => r({ code, out })); });
const ver = (h) => JSON.parse(fs.readFileSync(path.join(h, "Pilot", "extension", "manifest.json"), "utf8")).version, extra = (h) => fs.existsSync(path.join(h, "Pilot", "shared", "new-file.txt"));
const left = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith("pilot-update-")).length;
const fresh = async () => { const h = newHome(); const r = await install(h, ["--setup-only"]).done; ok(r.code === 0, r.out.slice(-300)); return h; };

await test("already the newest: says so, changes nothing", async () => { const h = await fresh(); now = now0; const r = await update(h); wipe(h); ok(r.code === 0 && /is the newest version/.test(r.out), r.code + r.out); });
await test("an older release is never installed", async () => { const h = await fresh(); now = "0.0.1"; file = pack("0.0.1"); const r = await update(h); const v = ver(h); wipe(h); ok(r.code === 0 && v === now0, r.out + v); });
await test("updates in one command, from a home folder with spaces and Arabic", async () => {
  const h0 = newHome(), h = path.join(h0, "Zoé نوح & Co"); fs.mkdirSync(h); { const i = spawnSync(process.execPath, [path.join(SRC, "install.mjs"), "--browser", BROWSER, "--setup-only"], { env: envFor(h), encoding: "utf8" }); ok(i.status === 0, i.stdout + i.stderr); } now = "9.9.9"; file = pack(now); const r = await update(h); const v = ver(h), x = extra(h), ff = JSON.parse(fs.readFileSync(path.join(h, "Pilot", "extension-firefox", "manifest.json"), "utf8")).version, again = await update(h); wipe(h0);
  ok(r.code === 0 && v === "9.9.9" && ff === v && x && /Done: Pilot 9\.9\.9/.test(r.out), r.code + r.out + v); ok(!/not recognized|syntax|cannot find/i.test(r.out), r.out); ok(/is the newest/.test(again.out), again.out); ok(!left(), "left its download behind"); return r.out.trim().split("\n")[1];
});
// The command as people will copy it, from the README and from what Claude is told, in every shell they may use.
await test("the command in the README works as it is written", async () => {
  const md = fs.readFileSync(path.join(SRC, "README.md"), "utf8"), line = md.match(WIN ? /^cmd \/c .*--update.*$/m : /^bash .*--update$/m)[0]; ok(fs.readFileSync(path.join(SRC, "shared", "update.mjs"), "utf8").replace(/\\\\/g, "\\").includes(line), "Claude is told another command"); const out = [];
  for (const [sh, run] of WIN ? [["cmd", (env) => spawn("cmd.exe", ["/d", "/s", "/c", `"${line}"`], { env, windowsVerbatimArguments: true })], ["PowerShell", (env) => spawn("powershell.exe", ["-NoProfile", "-Command", "-"], { env })]] : [["bash", (env) => spawn("bash", ["-c", line], { env })]]) {
    const h0 = newHome(), h = path.join(h0, "Sam Lee (Work)"); fs.mkdirSync(h); spawnSync(process.execPath, [path.join(SRC, "install.mjs"), "--browser", BROWSER, "--setup-only"], { env: envFor(h) }); now = "9.9.9"; file = pack(now);
    const p = run(envFor(h)); let o = ""; p.stdout.on("data", (d) => (o += d)); p.stderr.on("data", (d) => (o += d)); if (sh === "PowerShell") p.stdin.end(line + "\nexit $LASTEXITCODE\n"); const code = await new Promise((r) => p.on("close", r)); const v = ver(h); wipe(h0); ok(code === 0 && v === "9.9.9", `${sh}: ${code} ${o}`); out.push(sh);
  } return line + "  in " + out.join(", ");
});
await test("a download that is broken, missing or another version: the old one stays", async () => {
  const h = await fresh(); const out = []; now = "9.9.9"; for (const f of [Buffer.from("not an archive"), null, pack("9.9.8")]) { file = f; const r = await update(h); ok(r.code === 1 && ver(h) === now0 && !extra(h) && /You still have Pilot/.test(r.out), r.code + r.out); out.push(r.out.match(/did not work: (.{0,60})/)[1]); } wipe(h); ok(!left(), "left its download behind"); return out;
});
await test("GitHub can't be reached: says so, changes nothing", async () => { const h = await fresh(); const u = process.env.PILOT_UPDATE_URL; process.env.PILOT_UPDATE_URL = "http://127.0.0.1:9"; const r = await update(h); process.env.PILOT_UPDATE_URL = u; const v = ver(h); wipe(h); ok(r.code === 1 && v === now0 && /Could not reach GitHub/.test(r.out), r.out); });
await test("Pilot folder is a git clone: left alone", async () => { const h = await fresh(); fs.mkdirSync(path.join(h, "Pilot", ".git")); now = "9.9.9"; file = pack(now); const r = await update(h); const v = ver(h); wipe(h); ok(r.code === 1 && v === now0 && /git pull/.test(r.out), r.out); });

// The rest with a real browser. (Firefox's test browser loads its own copy of the add-on.)
if (!FF) {
  const h = newHome(), st = await sites(); const i = install(h); await until(() => /Waiting/.test(i.out)); const c = await chrome(h, st); const id = await sockId(h); i.kill(); linkManifest(h, c.dir);
  const say = async (m) => (await m.raw("tabs_context")).content.map((x) => x.text).join("\n"), state = path.join(runDir(h), "update.json"), asked = () => hits.filter((x) => x.url === "/releases/latest").length;
  await test("Claude hears about a new version once, and GitHub is asked once a day", async () => {
    hits.length = 0; now = "9.9.9"; slow = 1500; const a = mcp(h, id), b = mcp(h, id); const t = Date.now(); const first = await say(a); const ms = Date.now() - t; await until(() => asked()); slow = 0; await until(() => { try { return JSON.parse(fs.readFileSync(state, "utf8")).latest; } catch {} });
    const r = [await say(a), await say(a), await say(b)]; ok(!/is out/.test(first) && /Pilot 9\.9\.9 is out/.test(r[0]) && /--update/.test(r[0]) && !/is out/.test(r[1] + r[2]), JSON.stringify([first, ...r]).slice(0, 400)); ok(asked() === 1, "asked " + asked()); ok(hits.every((x) => !x.cookie && !/@/.test(JSON.stringify(x))), JSON.stringify(hits));
    fs.writeFileSync(state, JSON.stringify({ ...JSON.parse(fs.readFileSync(state, "utf8")), asked: Date.now() - 25 * 3600e3 })); await say(a); ok(await until(() => asked() === 2, 5000), "did not ask the next day"); a.stop(); b.stop(); return `first answer ${ms} ms while GitHub took 1500; sent: ${JSON.stringify(hits[0])}`;
  });
  await test("no-update-check: nothing is asked or said", async () => { const f = path.join(h, "Pilot", "no-update-check"); fs.writeFileSync(f, ""); fs.writeFileSync(state, JSON.stringify({ latest: "9.9.9" })); hits.length = 0; const m = mcp(h, id); const r = await say(m); await sleep(1000); m.stop(); fs.unlinkSync(f); ok(!/is out/.test(r) && !hits.length, r + hits.length); });
  await test("a running browser takes the new version by itself", async () => { now = "9.9.9"; file = pack(now); const u = await update(h); ok(u.code === 0, u.out); /* it waits for a quiet minute, so work is never cut off: pretend that one went by */ await c.cdp.worker("lastActivity = Date.now() - 61000"); const m = mcp(h, id); await m.call("whoami"); const w = await until(async () => { const x = await m.call("whoami").catch(() => null); return x?.codeStamp === "9.9.9" && x; }, 30000); const t = await m.call("tabs_create", { url: "https://shop.example/two" }); m.stop(); ok(w && w.version === "9.9.9", JSON.stringify(w)); ok(t.title === "Second page"); return `${now0} -> ${w.version}`; }, 90000);
  await c.kill(); st.stop(); wipe(h);
}
hub.close(); summary();
