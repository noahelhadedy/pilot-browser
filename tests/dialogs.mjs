// Every tool, on a page with all the awkward cases.
import { BROWSER, FF, SAF, LITE, NAME, lab, test, ok, fails, sleep, until } from "./lab.mjs"; import fs from "node:fs"; import path from "node:path"; 
const frames = (f) => { const b = fs.readFileSync(f); let n = 0; for (let i = 0; i < b.length - 3; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4 && b[i + 7] === 0) n++; return n; };
const L = await lab(), { m, home } = L, B = "https://shop.example"; const D = home + "/Downloads";
const tab = (await m.call("tabs_create", { url: B + "/app" })).tabId; const T = (o = {}) => ({ tabId: tab, ...o });
const js = async (t) => (await m.call("javascript_tool", T({ text: t }))); const log = () => js("JSON.stringify(LOG)").then((x) => JSON.stringify(x)); const ref = async (q) => { const r = String(await m.call("find", T({ query: q }))); const k = r.match(/\[(ref_[\d-]+)\]/); if (!k) throw new Error("no ref for " + q + ": " + r); return k[1]; };
const act = (action, o = {}) => m.call("computer", T({ action, ...o })); const has = async (s) => { const l = await log(); ok(l.includes(s), `log lacks "${s}": ${l.slice(-300)}`); };
const defs = (await m.rpc("tools/list")).result.tools; /* Brave hides the real screen size from every site: look at the page there. */ const PHONE_W = BROWSER === "brave" ? "document.documentElement.clientWidth" : "screen.width";

const c = L.c; let bad = 0; const end = Date.now() + 150000; let i = 0;
for (; Date.now() < end && bad < 6; i++) {
  await c.cdp.worker("self.__dl=[];1"); await js("LOG.length=0;1");
  await act("left_click", { ref: await ref("alert button") }); await m.call("handle_dialog", T({ accept: true }));
  await act("left_click", { ref: await ref("confirm button") }); await m.call("handle_dialog", T({ accept: false }));
  const o = await act("left_click", { ref: await ref("prompt button") }); const h = await m.call("handle_dialog", T({ accept: true, promptText: "sam" }));
  const l = await log(); if (!l.includes("prompt sam")) { bad++; console.log("D-BAD", i, l, "opened", JSON.stringify(o).slice(0, 200), "answer", JSON.stringify(h).slice(0, 200), "seen", await c.cdp.worker("JSON.stringify(self.__dl)")); }
}
console.log(`${i - bad}/${i} passed`); await L.c.kill(); process.exit(bad ? 1 : 0);
