// Things that go wrong: every one must end in a clear answer, and the next call must work.
import { addressOf, killHelper, LITE as FF, lab, test, ok, fails, sleep, until, mcp, sockId } from "./lab.mjs"; import fs from "node:fs"; import net from "node:net";
const L = await lab(), { m, home, c, id } = L, B = "https://shop.example"; const tab = (await m.call("tabs_create", { url: B + "/app" })).tabId; const T = (o = {}) => ({ tabId: tab, ...o });
const js = (t) => m.call("javascript_tool", T({ text: t })); const act = (action, o = {}) => m.call("computer", T({ action, ...o })); const alive = async () => { ok((await js("1+1")) == 2); };
const timed = async (p) => { const t = Date.now(); let r; try { r = "ok " + String(JSON.stringify(await p)).slice(0, 220); } catch (e) { r = "error: " + e.message.slice(0, 160); } return `${Date.now() - t} ms, ${r}`; };
for (let i = 0; i < 25; i++) await test("save_pdf " + i, async () => { const t = Date.now(); const r = await Promise.race([m.raw("save_pdf", {}), sleep(50000).then(() => "HANG")]); ok(r !== "HANG", "hang"); return Date.now() - t + " ms " + r.content[0].text.slice(0, 120); });
await L.end();
