// A browser that asks where to save every file (Brave from the start, others by a setting): Pilot has to say so, not wait.
import { BROWSER, lab, test, ok, fails } from "./lab.mjs";
const L = await lab({ prefs: { download: { prompt_for_download: true } } }), { m } = L; const tab = (await m.call("tabs_create", { url: "https://shop.example/app" })).tabId, T = (o = {}) => ({ tabId: tab, ...o });
await test("the Save question is reported", async () => {
  const since = Date.now(), r = String(await m.call("find", T({ query: "download report link" }))).match(/\[(ref_[\d-]+)\]/)[1];
  await m.call("computer", T({ action: "left_click", ref: r }));
  // Edge and Vivaldi ask in their own way, before there is a download at all: it is only known when the time is up.
  const wait = m.call("downloads", { wait: true, since, timeout: /edge|vivaldi/.test(BROWSER) ? 6 : 20 });
  const saved = await wait.then((d) => d.download, () => null);
  if (saved) { ok(saved.state === "complete"); return "this browser doesn't read the setting: it just saved the file"; }
  const e = await fails(wait, /asking where to save/); ok(Date.now() - since < 14000, "took " + (Date.now() - since)); return e;
});
await L.end();
