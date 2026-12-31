// Is Pilot registered where this browser really looks? Starts the browser plainly, with an empty home folder and no
// special settings, and checks that it made its data folder exactly where Pilot expects it.
import { FF, WIN, MAC, BROWSER, EXE, newHome, envFor, until, wipe, install, manifestOf, test, ok, summary, sleep } from "./lab.mjs"; import fs from "node:fs"; import path from "node:path"; import { spawn, execFileSync } from "node:child_process";
import { BROWSERS } from "../shared/platform.mjs"; const b = BROWSERS[BROWSER];
await test("data folder is where Pilot expects it", async () => {
  const h = newHome(); const win = b.win && path.join(h, "AppData", b.win[0].endsWith("Roaming") ? "Roaming" : "Local", b.win[1]); const want = path.normalize(FF && !WIN && !MAC ? path.join(h, ".config/mozilla/firefox") : WIN ? win : path.join(h, MAC ? "Library/Application Support" : ".config", b[MAC ? "mac" : "linux"]));
  const p = spawn(EXE, FF ? ["-no-remote", "about:blank"] : ["--no-first-run", "--no-default-browser-check", ...(process.platform === "linux" ? ["--no-sandbox"] : []), ...(MAC ? ["--use-mock-keychain"] : []), "about:blank"], { env: envFor(h), detached: !WIN, stdio: "ignore" });
  const found = await until(() => fs.existsSync(path.join(want, FF ? "profiles.ini" : "Local State")), 25000); const real = found ? [] : fs.readdirSync(h, { recursive: true }).filter((f) => /(Local State|profiles\.ini)$/.test(String(f))).slice(0, 3);
  if (WIN) try { execFileSync("taskkill", ["/pid", String(p.pid), "/t", "/f"], { stdio: "ignore" }); } catch {} else try { process.kill(-p.pid, "SIGKILL"); } catch {} await sleep(500); wipe(h); ok(found, `expected ${want}, found ${real.join(" , ") || "none"}`); return want.slice(h.length + 1);
}, 40000);
await test("installer registers it there", async () => { const h = newHome(); const r = await install(h, ["--setup-only"]).done; const m = manifestOf(h); const j = JSON.parse(fs.readFileSync(m, "utf8")); wipe(h); ok(r.code === 0 && /com\.pilot\.bridge/.test(j.name) && j.path.includes("Pilot"), r.out); return WIN ? "HKCU\\Software\\" + b.reg : m.slice(h.length + 1); });
summary();
