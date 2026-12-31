// Things that go wrong: every one must end in a clear answer, and the next call must work.
import { addressOf, killHelper, LITE as FF, lab, test, ok, fails, sleep, until, mcp, sockId } from "./lab.mjs"; import fs from "node:fs"; import net from "node:net";
const L = await lab(), { m, home, c, id } = L, B = "https://shop.example"; const tab = (await m.call("tabs_create", { url: B + "/app" })).tabId; const T = (o = {}) => ({ tabId: tab, ...o });
const js = (t) => m.call("javascript_tool", T({ text: t })); const act = (action, o = {}) => m.call("computer", T({ action, ...o })); const alive = async () => { ok((await js("1+1")) == 2); };
const timed = async (p) => { const t = Date.now(); let r; try { r = "ok " + String(JSON.stringify(await p)).slice(0, 220); } catch (e) { r = "error: " + e.message.slice(0, 160); } return `${Date.now() - t} ms, ${r}`; };
for (const end = Date.now() + 130000; Date.now() < end; ) {
await test("two sessions at once + 8 tabs in parallel", async () => { const m2 = mcp(home, id); const one = async (s, i) => { const t = (await s.call("tabs_create", { url: B + "/app" })).tabId; for (let k = 0; k < 3; k++) { const r = String(await s.call("find", { tabId: t, query: "add to cart" })).match(/ref_\d+/)[0]; await s.call("computer", { tabId: t, action: "left_click", ref: r }); } const n = await s.call("javascript_tool", { tabId: t, text: "+c.dataset.n" }); await s.call("tabs_close", { tabId: t }); return +n; }; const t = Date.now(); const r = await Promise.all(Array.from({ length: 8 }, (_, i) => one(i % 2 ? m : m2, i))); m2.stop(); ok(r.every((x) => x === 3), JSON.stringify(r)); return Date.now() - t + " ms"; });
}
await L.end();
