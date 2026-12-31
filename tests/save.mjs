// A browser that asks where to save every file (Brave from the start, others by a setting): Pilot has to say so, not wait.
import { lab, test, ok, fails } from "./lab.mjs";
const L = await lab({ prefs: { download: { prompt_for_download: true } } }), { m } = L; const tab = (await m.call("tabs_create", { url: "https://shop.example/app" })).tabId, T = (o = {}) => ({ tabId: tab, ...o });
await test("the Save question is reported at once", async () => { const since = Date.now(), r = String(await m.call("find", T({ query: "download report link" }))).match(/\[(ref_[\d-]+)\]/)[1]; await m.call("computer", T({ action: "left_click", ref: r })); const e = await fails(m.call("downloads", { wait: true, since, timeout: 20 }), /asking where to save/); ok(Date.now() - since < 12000, "took " + (Date.now() - since)); return e; });
await L.end();
