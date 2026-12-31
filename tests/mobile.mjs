import { lab, test, ok, sleep } from "./lab.mjs";
const L = await lab(), { m } = L, B = "https://shop.example"; const tab = (await m.call("tabs_create", { url: B + "/app" })).tabId; const T = (o = {}) => ({ tabId: tab, ...o });
const js = (t) => m.call("javascript_tool", T({ text: t })); const act = (action, o = {}) => m.call("computer", T({ action, ...o })); const ref = async (q) => String(await m.call("find", T({ query: q }))).match(/\[(ref_[\d-]+)\]/)[1];
for (const d of ["iphone", "android", "ipad"]) {
  await test(d + ": size", async () => { await m.call("resize_window", T({ device: d })); return js("innerWidth+' '+navigator.maxTouchPoints+' '+devicePixelRatio"); });
  await test(d + ": click", async () => { const n = +(await js("+(c.dataset.n||0)")); await act("left_click", { ref: await ref("add to cart") }); await sleep(300); const k = +(await js("+(c.dataset.n||0)")); ok(k === n + 1, `count ${n} -> ${k}`); });
  await test(d + ": second click", async () => { await act("left_click", { ref: await ref("add to cart") }); });
  await test(d + ": double click", () => act("double_click", { ref: "ref_1" }).catch((e) => { throw e; }));
  await test(d + ": right click", async () => act("right_click", { ref: await ref("right me") }));
  await test(d + ": hover", async () => act("hover", { ref: await ref("add to cart") }));
  await test(d + ": type", async () => { await act("left_click", { ref: await ref("notes field") }); await act("type", { text: "hi" }); return js("ta.value"); });
  await test(d + ": scroll", async () => { await js("scrollTo(0,0)"); await act("scroll", { scroll_direction: "down", scroll_amount: 5 }); await sleep(400); return js("scrollY"); });
  await test(d + ": drag", async () => act("left_click_drag", { start_coordinate: [40, 60], coordinate: [140, 60] }));
  await test(d + ": screenshot after", () => act("screenshot").then((s) => s.width + "x" + s.height));
  await m.call("navigate", T({ url: B + "/app" })).catch((e) => console.log("nav", e.message));
}
await test("reset: click works", async () => { await m.call("resize_window", T({ reset: true })); await act("left_click", { ref: await ref("add to cart") }); return js("c.dataset.n+' '+innerWidth"); });
await L.end();
