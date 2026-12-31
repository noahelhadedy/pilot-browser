// A closed browser is opened by Pilot and never comes to the front. It opens real windows, so it only runs on a test
// machine (CI), never on a person's Mac. OLD=1 opens it the old way, with an address, to see that the test notices.
import fs from "node:fs"; import net from "node:net"; import path from "node:path"; import { execFileSync, execSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url"; import { MAC, LITE, BROWSER, NAME, EXE, chrome, install, newHome, sites, addressOf, sockId, mcp, until, sleep, test, ok, summary, wipe } from "./lab.mjs"; import { BROWSERS } from "../shared/platform.mjs";
if (!MAC || LITE || BROWSER === "vivaldi" || !process.env.CI) { console.log("skip: only on a Mac test machine, for Chromium browsers other than Vivaldi\n\n0/0 passed"); process.exit(0); }
// (each macOS version writes the name its own way)
const raw = () => execFileSync("sh", ["-c", 'lsappinfo info -only name "$(lsappinfo front)"']).toString();
const front = () => { const s = raw(); return (s.match(/"([^"]+)" ASN/) || s.match(/="([^"]*)"/) || [])[1]; };
const windows = () => { try { return execFileSync("osascript", ["-e", `tell application "System Events" to count windows of (first process whose name is "${path.basename(EXE)}")`], { timeout: 5000 }).toString().trim(); } catch (e) { return "?"; } };
// The lab's extension is gone after a restart, and Chrome and Edge don't take one from the command line. There only the
// start itself is checked: the browser runs, with nothing in front.
const BRANDED = /^(chrome|edge)$/.test(BROWSER);
const st = await sites(), home = newHome(), inst = install(home); await until(() => /Waiting for/.test(inst.out), 20000);
const c = await chrome(home, st); const id = await sockId(home); console.log(`${c.version} (${BROWSER}), connected as ${id}`); await sleep(1500);
// RESTORE=1: the user has "Continue where you left off" on, and had two windows with a page each. The browser puts the
// first of them in the first window that opens, which is Claude's.
const RESTORE = !!process.env.RESTORE; if (RESTORE) { await c.cdp.worker('chrome.tabs.query({}).then((t) => chrome.tabs.update(t[0].id, { url: "https://shop.example/home" }))'); await c.openUserTab("https://shop.example/app"); await sleep(4000); }
await c.kill(); inst.kill();
// The same command Pilot uses, pointed at the lab's home folder and data folder instead of the person's.
const data = path.join(home, "Library/Application Support", BROWSERS[BROWSER].mac); fs.mkdirSync(path.dirname(data), { recursive: true }); fs.rmSync(data, { recursive: true, force: true }); fs.symlinkSync(c.dir, data); fs.writeFileSync(path.join(c.dir, "First Run"), "");
const edit = (f, a, b) => { const s = fs.readFileSync(f, "utf8"); if (s.split(a).length !== 2) throw new Error("not found once: " + a); fs.writeFileSync(f, s.replace(a, () => b)); };
const server = path.join(home, "Pilot/server/mcp.mjs");
edit(path.join(home, "Pilot/shared/platform.mjs"), '"-na", b.name, "--args", ', `"-na", b.name, "--env", ${JSON.stringify("HOME=" + home)}, "--env", ${JSON.stringify("CFFIXED_USER_HOME=" + home)}, "--args", ${JSON.stringify("--user-data-dir=" + c.dir)}, ${RESTORE ? '"--restore-last-session", ' : ""}"--use-mock-keychain", "--no-first-run", "--no-default-browser-check", "--ignore-certificate-errors", ${BRANDED ? "" : JSON.stringify("--load-extension=" + path.join(home, "Pilot/extension")) + ', "--disable-features=DisableLoadExtensionCommandLineSwitch", '}${JSON.stringify(`--host-resolver-rules=MAP *:443 127.0.0.1:${st.https}, MAP *:80 127.0.0.1:${st.http}`)}, `);
if (process.env.OLD) edit(server, "...(quiet ? [] : [\"https://pilot.invalid/wake\"])", "\"https://pilot.invalid/wake\"");
// A browser fresh from the internet makes macOS ask "are you sure?" the first time. A person has answered that long ago.
try { execFileSync("xattr", ["-dr", "com.apple.quarantine", EXE.replace(/\/Contents\/.*/, "")], { stdio: "ignore" }); } catch {}
execFileSync("open", ["-a", "TextEdit"]); if (!(await until(() => front() === "TextEdit", 15000))) console.log("in front before the test: " + raw().slice(0, 200)); await sleep(1000);
if (BRANDED) await test("closed browser: starts without coming to the front", async () => {
  const { openCommand } = await import(pathToFileURL(path.join(home, "Pilot/shared/platform.mjs")).href), o = openCommand(id, "Default", ...(process.env.OLD ? ["https://pilot.invalid/wake"] : [])); execFileSync(o.cmd, o.args, { timeout: 20000 });
  const seen = new Set(); for (let i = 0; i < 100; i++) { seen.add(front()); await sleep(100); }
  ok(execSync(`ps ax -o args | grep -F "user-data-dir=${c.dir}" | grep -v grep | wc -l`).toString().trim() > 0, "it did not start"); ok(!seen.has(NAME), "in front: " + [...seen]); return `in front: ${[...seen]}, windows: ${windows()}`;
});
else await test("closed browser: opened for Claude without coming to the front", async () => {
  const seen = []; let last; const t0 = Date.now(); const iv = setInterval(() => { const f = front(); if (f !== last) seen.push(`${((Date.now() - t0) / 1000).toFixed(1)} s ${(last = f)}`); }, 60);
  const m = mcp(home, id, server); let took, r;
  try { r = await m.call("tabs_create", { url: "https://shop.example/two" }); took = Date.now() - t0; await m.call("computer", { tabId: r.tabId, action: "screenshot" }); await sleep(3000); } catch (e) { let log = ""; try { log = fs.readFileSync(path.join(home, ".cache/pilot/host.log"), "utf8").slice(-300); } catch {} let ps = ""; try { ps = execSync(`ps ax -o args | grep -F "${c.dir}" | grep -v grep | head -1 | cut -c1-200`).toString(); } catch {} throw new Error(`${e.message.slice(0, 120)} | in front: ${seen.join(", ")} | running: ${ps || "no"} | log: ${log}`); } finally { clearInterval(iv); m.stop(); }
  ok(!seen.some((s) => s.includes(NAME)), "in front: " + seen.join(", ")); return `${took} ms, in front: ${seen.join(", ")}, windows: ${windows()}, ${r.title}`;
}, 100000);
if (RESTORE) await test("saved tabs come back and stay when Pilot tidies up", async () => {
  const m = mcp(home, id, server), all = async () => (await m.call("tabs_context", { all: true })).tabs.map((t) => new URL(t.url).pathname + (t.inClaudeWindow ? " (Claude's window)" : ""));
  const has = (l, p) => l.some((x) => x.split(" ")[0] === p); let before, after, did;
  try {
    before = await until(async () => { const l = await all(); return has(l, "/home") && has(l, "/app") && l; }, 10000) || (await all());
    did = await new Promise((done, no) => { const k = net.createConnection(addressOf(home, id)); let o = ""; k.on("error", no); k.on("data", (d) => { o += d; if (o.includes("\n")) { k.destroy(); done(o.trim()); } }); k.write(JSON.stringify({ id: 1, cmd: "_tidyUp", args: { force: true } }) + "\n"); });
    await sleep(1000); after = await all();
  } finally { m.stop(); }
  const r = `before: ${before} | after: ${after} | ${did}`; ok(has(before, "/home") && has(before, "/app"), "not restored: " + r); ok(has(after, "/home") && has(after, "/app"), "a saved tab was closed: " + r); ok(!has(after, "/two"), "Claude's tab is still open: " + r); return r;
}, 60000);
try { execSync(`pkill -f '${EXE}'`); } catch {} await sleep(1500); st.stop();
if (!RESTORE && !BRANDED && !process.env.OLD) await test("the same with saved tabs", async () => { const r = spawnSync(process.execPath, [process.argv[1]], { env: { ...process.env, RESTORE: "1" }, encoding: "utf8", timeout: 110000 }); console.log(r.stdout.replace(/^/gm, "   ")); ok(r.status === 0, (r.stdout.match(/^FAIL.*/m) || [r.stderr.slice(-400)])[0]); }, 120000); wipe(home); summary();
