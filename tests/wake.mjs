// A closed browser is opened by Pilot and never comes to the front. It opens real windows, so it only runs on a test
// machine (CI), never on a person's Mac. OLD=1 opens it the old way, with an address, to see that the test notices.
import fs from "node:fs"; import path from "node:path"; import { execFileSync, execSync } from "node:child_process";
import { pathToFileURL } from "node:url"; import { MAC, LITE, BROWSER, NAME, EXE, chrome, install, newHome, sites, sockId, mcp, until, sleep, test, ok, summary, wipe } from "./lab.mjs"; import { BROWSERS } from "../shared/platform.mjs";
if (!MAC || LITE || BROWSER === "vivaldi" || !process.env.CI) { console.log("skip: only on a Mac test machine, for Chromium browsers other than Vivaldi\n\n0/0 passed"); process.exit(0); }
// (each macOS version writes the name its own way)
const raw = () => execFileSync("sh", ["-c", 'lsappinfo info -only name "$(lsappinfo front)"']).toString();
const front = () => { const s = raw(); return (s.match(/"([^"]+)" ASN/) || s.match(/="([^"]*)"/) || [])[1]; };
const windows = () => { try { return execFileSync("osascript", ["-e", `tell application "System Events" to count windows of (first process whose name is "${path.basename(EXE)}")`], { timeout: 5000 }).toString().trim(); } catch (e) { return "?"; } };
// The lab's extension is gone after a restart, and Chrome and Edge don't take one from the command line. There only the
// start itself is checked: the browser runs, with nothing in front.
const BRANDED = /^(chrome|edge)$/.test(BROWSER);
const st = await sites(), home = newHome(), inst = install(home); await until(() => /Waiting for/.test(inst.out), 20000);
const c = await chrome(home, st); const id = await sockId(home); console.log(`${c.version} (${BROWSER}), connected as ${id}`); await sleep(1500); await c.kill(); inst.kill();
// The same command Pilot uses, pointed at the lab's home folder and data folder instead of the person's.
const data = path.join(home, "Library/Application Support", BROWSERS[BROWSER].mac); fs.mkdirSync(path.dirname(data), { recursive: true }); fs.rmSync(data, { recursive: true, force: true }); fs.symlinkSync(c.dir, data); fs.writeFileSync(path.join(c.dir, "First Run"), "");
const edit = (f, a, b) => { const s = fs.readFileSync(f, "utf8"); if (s.split(a).length !== 2) throw new Error("not found once: " + a); fs.writeFileSync(f, s.replace(a, () => b)); };
const server = path.join(home, "Pilot/server/mcp.mjs");
edit(path.join(home, "Pilot/shared/platform.mjs"), '"-na", b.name, "--args", ', `"-na", b.name, "--env", ${JSON.stringify("HOME=" + home)}, "--env", ${JSON.stringify("CFFIXED_USER_HOME=" + home)}, "--args", ${JSON.stringify("--user-data-dir=" + c.dir)}, "--use-mock-keychain", "--no-first-run", "--no-default-browser-check", "--ignore-certificate-errors", ${BRANDED ? "" : JSON.stringify("--load-extension=" + path.join(home, "Pilot/extension")) + ', "--disable-features=DisableLoadExtensionCommandLineSwitch", '}${JSON.stringify(`--host-resolver-rules=MAP *:443 127.0.0.1:${st.https}, MAP *:80 127.0.0.1:${st.http}`)}, `);
if (process.env.OLD) edit(server, "(quiet ? openCommand(argEmail, dir) : wake())", "wake()");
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
try { execSync(`pkill -f '${EXE}'`); } catch {} await sleep(1500); st.stop(); wipe(home); summary();
