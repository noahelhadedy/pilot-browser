// Pilot: service worker.
// Same abilities as the official Claude in Chrome extension, but no Claude account: it talks only to the
// local native host (com.pilot.bridge), which the per-stream MCP server (server/mcp.mjs) reaches over
// a Unix socket. Real input, screenshots, console and network go through chrome.debugger (Chrome shows its
// "started debugging this browser" bar while a Claude tab is attached; it detaches after 2 idle minutes).
// Rules: never focus a window or bring Chrome forward. Claude's tabs live in ONE minimized window.
// Claude may only act on tabs in that window (tabs_adopt moves one of the user's tabs there on purpose).
// Busy sites (SLOW_HOSTS): actions are spaced out and capped per minute, so Claude does not flood them.
// Safety: banking / payments / crypto / trading sites are blocked; the toolbar button stops Claude.

const HOST = "com.pilot.bridge";
const VERSION = chrome.runtime.getManifest().version;
// Bump on every code change: a profile that was shut down can wake up running Chrome's cached copy of the old
// code (the manifest is re-read, the service worker isn't). The MCP server compares this with the file on disk
// and reloads the extension when they differ.
const CODE_STAMP = "1.1.0.5";
const IDLE_DETACH_MS = 2 * 60 * 1000; // the yellow "debugging" bar goes away 2 min after Claude stops
const FRAME_MAX_W = 1280; // screenshots are scaled to fit this frame; Claude's coordinates use the frame
const FRAME_MAX_H = 900;
const MIN_NATURAL = { width: 1000, height: 600 }; // a smaller real window gets an emulated viewport of the size below
const ROOMY = { width: 1280, height: 860 };
let port = null;
let retryTimer = null;
const CANNOT = chrome.debugger.CANNOT || { emulate: [] }; // Firefox: what it has no way to do (see firefox.js)
const IS_MAC = /Mac/.test(navigator.userAgent);
const IS_LINUX = /Linux/.test(navigator.userAgent);
// Which browser this is, when it says so (the installer's own guess is used otherwise). One helper serves them all, and
// the same email can be signed in to two browsers.
const BROWSER = (() => {
  const names = ((navigator.userAgentData && navigator.userAgentData.brands) || []).map((b) => b.brand).join(" ") + " " + navigator.userAgent;
  return /PilotSafari/.test(names) ? "safari" : /Firefox\//.test(names) ? "firefox" : /Edge?\b|Edg\//.test(names) ? "edge" : /Brave/.test(names) ? "brave" : /Vivaldi/.test(names) ? "vivaldi" : /Opera|OPR\//.test(names) ? "opera" : null;
})();

// Vivaldi calls itself Chrome everywhere, but adds a field of its own to every window and tab.
let vivaldi = null;
async function browserName() {
  if (BROWSER) return BROWSER;
  if (vivaldi === null) {
    const [ws, ts] = await Promise.all([chrome.windows.getAll().catch(() => []), chrome.tabs.query({}).catch(() => [])]);
    if (ws.length || ts.length) vivaldi = [...ws, ...ts].some((x) => "vivExtData" in x);
  }
  return vivaldi ? "vivaldi" : null;
}

// Social, marketplace and search sites: actions here are spaced out and capped (see pace).
const SLOW_HOSTS = ["linkedin.com", "instagram.com", "facebook.com", "messenger.com", "x.com", "twitter.com", "threads.net",
  "threads.com", "tiktok.com", "snapchat.com", "reddit.com", "pinterest.com", "quora.com", "upwork.com", "fiverr.com",
  "freelancer.com", "contra.com", "behance.net", "dribbble.com", "youtube.com", "amazon.com", "amazon.sa", "amazon.eg",
  "amazon.ae", "noon.com", "ebay.com", "airbnb.com", "booking.com", "discord.com", "producthunt.com", "medium.com",
  "web.whatsapp.com", "web.telegram.org", "accounts.google.com", "myaccount.google.com"];
const SLOW_EXACT = ["google.com", "www.google.com"]; // Google search, not Docs or Sheets

// Banking, payments, money transfer, crypto and trading: Claude never opens or uses these (like the official
// extension). Any host with "bank" in its name is blocked too.
const BLOCKED_HOSTS = [
  "nbe.com.eg", "cibeg.com", "banquemisr.com", "qnbalahli.com", "qnb.com.eg", "alexbank.com", "hsbc.com.eg", "aaib.com",
  "bdc.com.eg", "banqueducaire.com", "faisalbank.com.eg", "adib.eg", "emiratesnbd.com.eg", "fabmisr.com.eg",
  "alrajhibank.com.sa", "alahli.com", "snb.com.sa", "riyadbank.com", "sab.com", "anb.com.sa", "bankalbilad.com",
  "alinma.com", "bsf.com.sa", "saib.com.sa", "emiratesnbd.com", "mashreq.com", "adcb.com", "hsbc.com", "chase.com",
  "citi.com", "barclays.co.uk", "barclays.com", "santander.com", "santander.co.uk", "natwest.com", "binance.us",
  "pay.google.com", "payments.google.com", "dashboard.stripe.com", "wellsfargo.com", "americanexpress.com",
  "paypal.com", "paypal.me", "wise.com", "transferwise.com", "payoneer.com", "revolut.com", "westernunion.com",
  "moneygram.com", "remitly.com", "worldremit.com", "skrill.com", "neteller.com", "venmo.com", "cash.app", "zelle.com",
  "instapay.eg", "ipn.eg", "fawry.com", "myfawry.com", "valu.com.eg", "stcpay.com.sa", "urpay.com.sa",
  "binance.com", "coinbase.com", "kraken.com", "bybit.com", "okx.com", "kucoin.com", "bitget.com", "crypto.com", "gate.io",
  "htx.com", "huobi.com", "mexc.com", "bitfinex.com", "bitstamp.net", "gemini.com", "blockchain.com", "metamask.io",
  "phantom.app", "uniswap.org", "pancakeswap.finance", "trustwallet.com", "bitpanda.com", "rain.com", "bitoasis.net",
  "exodus.com", "robinhood.com", "etoro.com", "interactivebrokers.com", "ibkr.com", "webull.com", "plus500.com",
  "exness.com", "xm.com", "icmarkets.com", "oanda.com", "schwab.com", "fidelity.com", "vanguard.com", "etrade.com",
  "thndr.app", "derayah.com", "sahmcapital.com", "alrajhi-capital.sa",
];
// The user's own apps in development: the only places where Claude may fill a password field (test accounts).
function isLocalDev(url) {
  const h = hostOf(url);
  return /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(h) || /\.(localhost|test)$/.test(h);
}
const SECRET_FIELD =
  "Pilot never types into a password, one-time-code or card field. Signing in with a password or a code is the user's to do: " +
  "call ask_user_to_sign_in with this tab (it notifies them and waits until they have signed in), then carry on.";

function hostOf(url) {
  try {
    // view-source:https://x and blob:https://x carry the real site inside; "paypal.com." is paypal.com too.
    const u = new URL(String(url || "").replace(/^(?:view-source:|blob:)+/i, ""));
    return /^https?:$/.test(u.protocol) ? u.hostname.toLowerCase().replace(/\.+$/, "") : "";
  } catch (e) {
    return "";
  }
}
const hostIn = (host, list) => list.some((d) => host === d || host.endsWith("." + d));
function blockedReason(url) {
  const h = hostOf(url);
  if (!h) return null;
  if (hostIn(h, BLOCKED_HOSTS) || h.split(".").slice(0, -1).some((l) => l.includes("bank")))
    return `${h} is a banking, payments, crypto or trading site. Pilot does not open or use these sites: The user does it themselves.`;
  return null;
}
// Claude only opens web pages (and blank or local files): no view-source:, data:, javascript:, chrome:// etc.
// "example.com" -> https://example.com, "localhost:3000" -> http://localhost:3000
function withScheme(url) {
  const u = String(url || "").trim();
  if (/^\d+$/.test(u)) throw new Error(`"${u}" is not a web address`); // browsers read it as an IP number and can wait for it for a long time
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(u) || u === "back" || u === "forward") return u;
  return (/^(localhost|127\.|\[::1\]|[^/]+\.(localhost|test)(:|\/|$))/i.test(u) ? "http://" : "https://") + u;
}
function schemeError(url) {
  const u = String(url || "");
  if (/^(https?:\/\/|file:\/\/|about:blank$)/i.test(u) || u === "back" || u === "forward") return null;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) return null; // no scheme: "example.com" gets https:// added
  return `only http(s) pages can be opened (got "${u.slice(0, 40)}")`;
}
const isSlow = (url) => {
  const h = hostOf(url);
  return !!h && (hostIn(h, SLOW_HOSTS) || SLOW_EXACT.includes(h));
};

// ---------------- native host connection ----------------
async function profileEmail() {
  try {
    const info = await chrome.identity.getProfileUserInfo({ accountStatus: "ANY" });
    if (info && info.email) return info.email;
  } catch (e) {}
  const { fallbackId } = await chrome.storage.local.get("fallbackId");
  if (fallbackId) return fallbackId;
  const id = "profile-" + crypto.randomUUID().slice(0, 8);
  await chrome.storage.local.set({ fallbackId: id });
  return id;
}

function connect() {
  if (port) return;
  clearTimeout(retryTimer);
  try {
    port = chrome.runtime.connectNative(HOST);
  } catch (e) {
    port = null;
    retryTimer = setTimeout(connect, 10000);
    return;
  }
  const myPort = port;
  port.onMessage.addListener((m) => onMessage(m, myPort));
  const since = Date.now();
  port.onDisconnect.addListener(() => {
    if (port === myPort) port = null;
    // It worked until now: try again at once. It ended right away (not installed yet): every 10 s.
    retryTimer = setTimeout(connect, Date.now() - since > 5000 ? 500 : 10000);
  });
  Promise.all([profileEmail(), browserName()]).then(([email, browser]) => port && port.postMessage({ type: "hello", email, browser, version: VERSION }));
}
chrome.runtime.onStartup.addListener(() => {
  chrome.storage.local.remove(["agentWin", "views", "emus", "adopted", "ours"]); // new browser session: old window and tab ids mean nothing now
  connect();
});
chrome.runtime.onInstalled.addListener((d) => {
  connect();
});
connect();

// ---------------- Stop button (toolbar) + "Claude is working" badge ----------------
const STOPPED = "The user stopped Claude in this Chrome profile (the Pilot button in Chrome's toolbar). Ask them before you continue; they click the button again to allow it.";
let paused = false;
let inflight = 0;
let idleTimer = null;
function badge() {
  const set = (text, color, title) => {
    chrome.action.setBadgeText({ text }).catch(() => {});
    if (color) chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
    chrome.action.setTitle({ title }).catch(() => {});
  };
  if (paused) set("OFF", "#C62828", "Pilot is off in this profile. Click to let Claude work again.");
  else if (inflight > 0) set("•", "#D97757", "Claude is working in Chrome. Click to stop it now.");
  else set("", null, "Pilot is on. Click to turn it off.");
}
const pausedLoaded = chrome.storage.local.get("paused").then((v) => {
  paused = !!v.paused;
  badge();
});
async function setPaused(on) {
  await pausedLoaded;
  paused = !!on;
  await chrome.storage.local.set({ paused });
  // detaching ends every running action at once (and removes Chrome's yellow debugging bar)
  if (paused) for (const tabId of [...dbg.keys()]) detach(tabId);
  badge();
}
chrome.action.onClicked.addListener(() => setPaused(!paused));

// ---------------- helpers ----------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) =>
  Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out after ${ms / 1000}s`)), ms))]);

async function viewOverride(tabId) {
  const { views } = await chrome.storage.local.get("views");
  return (views && views[tabId]) || null;
}
// ---- helpers: emulation, device presets ----
const blobToB64 = async (blob) => b64(await blob.arrayBuffer());
const slug = (s) => String(s || "page").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "page";
const EMU_KEYS = ["colorScheme", "reducedMotion", "contrast", "forcedColors", "media", "offline", "latencyMs", "downloadKbps", "uploadKbps", "geolocation", "timezone", "locale", "userAgent", "blockUrls"];
// Browser name and language go to the site in one setting, shared by phone sizes and emulate: always set both.
const agentPlatform = (ua) => (/iPhone|iPad/.test(ua) ? "iPhone" : /Android/.test(ua) ? "Linux armv8l" : "");
async function applyAgent(tabId, v, e) {
  const userAgent = (e && e.userAgent) || (v && v.userAgent) || navigator.userAgent;
  const l = e && e.locale;
  const platform = v && v.mobile ? agentPlatform(userAgent) : "";
  await cdp(tabId, "Network.setUserAgentOverride", { userAgent, ...(platform ? { platform } : {}), ...(l ? { acceptLanguage: l.includes("-") ? `${l},${l.split("-")[0]}` : l } : {}) }).catch(() => {});
}
async function applyEmu(tabId, e, prev = {}) {
  const refused = []; // what this browser does not let an extension change
  const run = (m, p, key) => cdp(tabId, m, p).catch((x) => { if (key && e[key]) refused.push(`${key}: ${String((x && x.message) || x).replace(/^.*"message":"([^"]+)".*$/, "$1")}`); });
  const feat = (name, v) => ({ name, value: v || "" });
  if (["colorScheme", "reducedMotion", "contrast", "forcedColors", "media"].some((k) => e[k] || prev[k]))
    await run("Emulation.setEmulatedMedia", { media: e.media || "", features: [feat("prefers-color-scheme", e.colorScheme), feat("prefers-reduced-motion", e.reducedMotion), feat("prefers-contrast", e.contrast), feat("forced-colors", e.forcedColors)] });
  if (["offline", "latencyMs", "downloadKbps", "uploadKbps"].some((k) => e[k] != null || prev[k] != null))
    await run("Network.emulateNetworkConditions", { offline: !!e.offline, latency: Number(e.latencyMs) || 0, downloadThroughput: e.downloadKbps ? (e.downloadKbps * 1024) / 8 : -1, uploadThroughput: e.uploadKbps ? (e.uploadKbps * 1024) / 8 : -1 });
  if (e.geolocation) await run("Emulation.setGeolocationOverride", { latitude: e.geolocation.latitude, longitude: e.geolocation.longitude, accuracy: e.geolocation.accuracy || 50 });
  else if (prev.geolocation) await run("Emulation.clearGeolocationOverride");
  if (e.timezone || prev.timezone) await run("Emulation.setTimezoneOverride", { timezoneId: e.timezone || "" }, "timezone");
  if (e.locale || prev.locale) await run("Emulation.setLocaleOverride", e.locale ? { locale: e.locale } : {}, "locale");
  if (e.userAgent || prev.userAgent || e.locale || prev.locale) await applyAgent(tabId, await viewOverride(tabId), e);
  if ((e.blockUrls && e.blockUrls.length) || (prev.blockUrls && prev.blockUrls.length)) await run("Network.setBlockedURLs", { urls: e.blockUrls || [] });
  return refused;
}
async function reapplyEmu(tabId) {
  const { emus } = await chrome.storage.local.get("emus");
  if (emus && emus[tabId]) await applyEmu(tabId, emus[tabId]);
}
const CHROME_VER = (navigator.userAgent.match(/Chrome\/([\d.]+)/) || [])[1] || "140.0.0.0";
const DEVICES = {
  iphone: { width: 393, height: 852, deviceScaleFactor: 3, mobile: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" },
  "iphone-pro-max": { width: 440, height: 956, deviceScaleFactor: 3, mobile: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" },
  android: { width: 412, height: 915, deviceScaleFactor: 2.625, mobile: true, userAgent: `Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VER} Mobile Safari/537.36` },
  ipad: { width: 820, height: 1180, deviceScaleFactor: 2, mobile: true, userAgent: "Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1" },
};
async function applyView(tabId, v) {
  const st = dbg.get(tabId);
  if (st) st.touch = !!(v && v.mobile);
  const run = (m, p) => cdp(tabId, m, p).catch(() => {});
  if (!v) {
    await run("Emulation.clearDeviceMetricsOverride");
    await run("Emulation.setTouchEmulationEnabled", { enabled: false });
    return;
  }
  await run("Emulation.setDeviceMetricsOverride", { width: v.width, height: v.height, deviceScaleFactor: v.deviceScaleFactor || 0, mobile: !!v.mobile });
  if (v.mobile) {
    // Taps are sent as touch events (see tap). Turning mouse events into touches (setEmitTouchEventsForMouse)
    // left every click waiting for an answer that never came.
    await run("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  }
  if (v.userAgent) await applyAgent(tabId, v, ((await chrome.storage.local.get("emus")).emus || {})[tabId]);
}


// Precise short waits. setTimeout here fires ~200 ms late (macOS coalesces timers of a background Chrome),
// so short waits spin on MessageChannel ticks (~1-3 ms each); long waits sleep first, then spin the rest.
const mc = new MessageChannel();
let mcWaiters = [];
let mcPending = false; // one message in flight at most: with several waits at once (parallel tabs) a message per
// waiter multiplied on every round and flooded the extension until it stopped answering
mc.port1.onmessage = () => {
  mcPending = false;
  const w = mcWaiters;
  mcWaiters = [];
  for (const f of w) f();
};
const tick = () => new Promise((r) => {
  mcWaiters.push(r);
  if (!mcPending) {
    mcPending = true;
    mc.port2.postMessage(0);
  }
});
async function wait(ms) {
  const end = performance.now() + ms;
  if (ms > 450) await sleep(ms - 320);
  while (performance.now() < end) {
    if (paused) throw new Error(STOPPED);
    await tick();
  }
}

// Long waits: cheap, and the Stop button ends them within half a second.
async function idle(ms) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (paused) throw new Error(STOPPED);
    await sleep(Math.min(500, end - Date.now()));
  }
}

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// Timers are slow here: macOS coalesces timers of a background Chrome (setTimeout(10) took ~200 ms in tests),
// so waits are event-driven. onEvent records main-frame navigation times and wakes waiters.
function nextNavEvent(tabId, ms) {
  return new Promise((resolve) => {
    const s = dbg.get(tabId);
    if (!s) return setTimeout(resolve, Math.min(ms, 250));
    s.waiters = s.waiters || [];
    const done = () => {
      clearTimeout(t);
      const i = s.waiters.indexOf(done);
      if (i >= 0) s.waiters.splice(i, 1);
      resolve();
    };
    const t = setTimeout(done, Math.max(0, ms));
    s.waiters.push(done);
  });
}
const tabStatus = async (tabId) => { try { return (await chrome.tabs.get(tabId)).status; } catch (e) { return null; } };

// Wait for a main-frame navigation that started at/after `since`: give it startWindowMs to begin, then wait
// until it stops loading (max maxMs). Returns at once when nothing navigates.
async function waitNav(tabId, since, startWindowMs, maxMs = 15000) {
  const deadline = Date.now() + maxMs;
  const s0 = dbg.get(tabId) || {};
  const startBy = Date.now() + ((s0.navReqAt || 0) >= since ? Math.max(startWindowMs, 1000) : startWindowMs);
  for (;;) {
    if (paused) throw new Error(STOPPED);
    const s = dbg.get(tabId) || {};
    if (s.dialog && s.dialog.type === "beforeunload") return "dialog"; // "Leave site?" holds the navigation
    const st = await tabStatus(tabId);
    if (!st) return;
    if ((s.loadStartAt || 0) >= since || st === "loading") break;
    if (Date.now() >= startBy) return;
    await nextNavEvent(tabId, startBy - Date.now());
  }
  let completeSince = 0;
  while (Date.now() < deadline) {
    if (paused) throw new Error(STOPPED);
    const s = dbg.get(tabId) || {};
    if (s.dialog && s.dialog.type === "beforeunload") return "dialog";
    const st = await tabStatus(tabId);
    if (!st) return;
    const started = (s.loadStartAt || 0) >= since;
    if (st === "complete") {
      if (!started || (s.loadStopAt || 0) >= s.loadStartAt) return;
      completeSince = completeSince || Date.now();
      if (Date.now() - completeSince > 1500) return; // stop event missed: don't hang
    } else completeSince = 0;
    await nextNavEvent(tabId, Math.min(deadline - Date.now(), 500));
  }
  return "slow";
}

// After an input action. A navigation that a click/key starts is announced (frameRequestedNavigation,
// frameStartedLoading) while the renderer handles the input, so one round-trip on the same DevTools pipe is
// enough to know: no fixed delay unless the page really navigates.
async function settle(tabId, since = Date.now() - 1000) {
  mark("settle-start");
  // The page freezes behind alert/confirm until handle_dialog, and one can open just after the click returns:
  // input() stops waiting as soon as a dialog shows.
  if ((await input(tabId, "Runtime.evaluate", { expression: "0" }).catch(() => ({}))).dialog || (dbg.get(tabId) || {}).dialog) return;
  const s = dbg.get(tabId) || {};
  const st = await tabStatus(tabId);
  if (st && ((s.navReqAt || 0) >= since || (s.loadStartAt || 0) >= since)) {
    await waitNav(tabId, since, 0);
    await guardUrl(tabId); // a click that led to a bank/payment site: back to blank, and say why
  }
  mark("settle-end");
}

const SLOW_NOTE = "the page is still loading after 30 s. Use wait_for, or read what is there already.";
const navFail = new Map(); // tabId -> why the last page load failed (site down, wrong address, no internet)
chrome.webNavigation.onErrorOccurred.addListener((d) => { if (d.frameId === 0 && !/ERR_ABORTED|2152398850/.test(d.error)) navFail.set(d.tabId, { at: Date.now(), error: d.error }); });
async function landed(tabId, since, r) {
  const f = navFail.get(tabId);
  const info = await tabInfo(tabId);
  if (f && f.at >= since) return { ...info, error: `the page did not load (${f.error})` };
  // Firefox doesn't always report it, but no extension can run in its error page.
  if (chrome.debugger.CANNOT && /^https?:/.test(info.url)) {
    const e = await chrome.scripting.executeScript({ target: { tabId }, func: () => 1 }).then(() => null, (x) => x);
    if (e && /host permission/i.test(e.message)) return { ...info, error: `the page did not load (${info.title || "error page"})` };
  }
  return r === "slow" ? { ...info, note: SLOW_NOTE } : info;
}
async function tabInfo(tabId) {
  const t = await chrome.tabs.get(tabId);
  return { tabId: t.id, url: t.url, title: t.title };
}

// ---------------- Claude's window ----------------
async function agentWindowId() {
  // Kept in storage.local so an extension reload/update finds its window again (session storage is wiped then).
  // Window ids are only valid until Chrome restarts, so onStartup forgets it.
  const { agentWin } = await chrome.storage.local.get("agentWin");
  if (agentWin) {
    try {
      await chrome.windows.get(agentWin);
      return agentWin;
    } catch (e) {}
  }
  return null;
}

// A minimized window opens at the size of the whole screen (2528 px wide on a big display): pages then
// render huge and screenshots get squeezed. Give it a common laptop size, keeping it minimized.
const AGENT_WIN = { width: 1440, height: 900 };
// Where Claude's window goes in Vivaldi, which has to show it. Not always the same place: macOS stops drawing a window that
// another one covers completely, and two profiles' windows would do that to each other.
const spot = () => ({ left: 20 + Math.round(Math.random() * 200), top: 40 + Math.round(Math.random() * 120), width: AGENT_WIN.width, height: AGENT_WIN.height });
// On macOS Vivaldi sometimes makes a window that was asked for minimized 0 x 0 big, and nothing in it ever loads.
async function hasSize(winId) {
  for (let i = 0; i < 4; i++) {
    const w = await chrome.windows.get(winId).catch(() => null);
    if (!w || w.state !== "normal" || (w.width > 300 && w.height > 200)) return;
    if (i === 2) await chrome.windows.update(winId, { state: "minimized" }).then(() => sleep(400)).then(() => chrome.windows.update(winId, { state: "normal", focused: false })).catch(() => {});
    await chrome.windows.update(winId, spot()).catch(() => {});
    await sleep(300);
  }
}
async function fitWindow(winId) {
  const w = await chrome.windows.get(winId);
  const before = { state: w.state, width: w.width, height: w.height };
  if (Math.abs(w.width - AGENT_WIN.width) > 40 || Math.abs(w.height - AGENT_WIN.height) > 40) {
    await chrome.windows.update(winId, { width: AGENT_WIN.width, height: AGENT_WIN.height }).catch(() => {});
    const w2 = await chrome.windows.get(winId);
    if (w2.state !== "minimized") await keepMinimized(winId);
  }
  const w3 = await chrome.windows.get(winId);
  return { before, after: { state: w3.state, width: w3.width, height: w3.height } };
}

// Keep Claude's window minimized (a new active tab or a resize can bring it back on some macOS versions).
let vivDown = null;
async function keepMinimized(winId, now = false) {
  if (userIsUsing(winId)) return; // The user is signing in there: leave the window in front of them
  if (vivaldi && !now) {
    // see vivUp: down again once Claude has been quiet for a while
    clearTimeout(vivDown);
    vivDown = setTimeout(() => keepMinimized(winId, !inflight), 15000);
    return;
  }
  const w = await chrome.windows.get(winId).catch(() => null);
  if (w && w.state !== "minimized") await chrome.windows.update(winId, { state: "minimized" }).catch(() => {});
}

// Firefox on macOS can bring a new window up again right after it was minimized: look once more a moment later.
function stayDown(winId) {
  if (IS_MAC && chrome.debugger.CANNOT) for (const ms of [500, 1500]) setTimeout(() => keepMinimized(winId), ms);
}

// Claude's window lives while Claude works: tabs_close leaves a blank tab (reused by the next tabs_create), and
// tidyUp closes the window once Pilot has been idle a while (every Chrome window Claude opens gets closed).
const claimed = new Set();
const closing = new Set(); // tabs that tabs_close is closing right now
let winChain = Promise.resolve();
// The tabs that Pilot, or a page of its own, opened. Others can turn up in Claude's window too: with "Continue where you
// left off" on, the browser puts saved tabs in the first window it finds. Those are the user's, and Pilot never closes them.
// (Firefox and Safari don't put saved tabs there, and don't always say which page opened a tab.)
const ours = new Set();
const isOurs = (t) => !!chrome.debugger.CANNOT || ours.has(t.id) || ours.has(t.openerTabId);
const oursLoaded = chrome.storage.local.get(["ours", "agentWin"]).then(async (st) => {
  // No list yet, but a window: it was opened by the version before this one.
  for (const id of st.ours || (st.agentWin ? (await chrome.tabs.query({ windowId: st.agentWin })).map((t) => t.id) : [])) ours.add(id);
}).catch(() => {});
const saveOurs = () => oursLoaded.then(() => chrome.storage.local.set({ ours: [...ours] })).catch(() => {});
function markOurs(tabId) {
  ours.add(tabId);
  return saveOurs();
}
const serialWin = (fn) => {
  const p = winChain.then(fn);
  winChain = p.catch(() => {});
  return p;
};
// Vivaldi's own interface is a web page: a new tab only starts to load once that page is drawn, so never in a window that
// was minimized right away. Wait until it did, and show the window for a moment (without the focus) when it doesn't.
async function drawn(tabId, patience = 8000) {
  if ((await browserName()) !== "vivaldi") return true;
  const ready = async (ms) => {
    for (const end = Date.now() + ms; Date.now() < end; await wait(100)) {
      const t = await chrome.tabs.get(tabId).catch(() => null);
      if (!t || (t.width > 0 && (t.url || t.status === "complete"))) return true;
      if (!t.active) {
        // Right after a profile starts, Vivaldi puts its own start page in front of ours in the new window. A tab behind it never loads.
        await chrome.tabs.update(tabId, { active: true }).catch(() => {});
        for (const x of await chrome.tabs.query({ windowId: t.windowId }))
          if (x.id !== tabId && /^(chrome|vivaldi):\/\/(vivaldi-webui\/)?(startpage|newtab)/.test(x.url || x.pendingUrl || "")) await chrome.tabs.remove(x.id).catch(() => {});
      }
    }
    return false;
  };
  if (await ready(1500)) return true;
  await chrome.tabs.get(tabId).then((t) => hasSize(t.windowId)).catch(() => {});
  if (await ready(1000)) return true;
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (t) await chrome.windows.update(t.windowId, { state: "normal", focused: false }).then(() => sleep(300)).then(() => hasSize(t.windowId)).catch(() => {});
  return ready(patience);
}
const newAgentTab = () => serialWin(() => vivTurn(newAgentTabNow));
async function newAgentTabNow() {
  const win = await agentWindowId();
  if (win) {
    const blank = (await chrome.tabs.query({ windowId: win })).find(
      (t) => (t.url === "about:blank" || t.pendingUrl === "about:blank") && !claimed.has(t.id) && !dbg.has(t.id));
    let id;
    if (blank) {
      id = blank.id;
      if (!blank.active) await chrome.tabs.update(id, { active: true });
    } else id = (await chrome.tabs.create({ windowId: win, url: "about:blank", active: true })).id;
    claimed.add(id);
    await markOurs(id);
    chrome.tabs.update(id, { autoDiscardable: false }).catch(() => {});
    await drawn(id);
    await keepMinimized(win);
    stayDown(win);
    return id;
  }
  const viv = (await browserName()) === "vivaldi";
  let w;
  const dead = [];
  for (let k = 0; ; k++) {
    w = await chrome.windows.create({ url: "about:blank", focused: false, ...(viv && IS_MAC ? spot() : { state: "minimized" }) });
    if (!viv || k === 3 || (await drawn(w.tabs[0].id, 1500))) break;
    // While a Vivaldi profile is still starting, a new window can come up with a dead tab in it. A new one works.
    dead.push(w.id);
    await sleep(700);
  }
  for (const id of dead) await chrome.windows.remove(id).catch(() => {}); // only now: a profile without a window shuts down
  await chrome.storage.local.set({ agentWin: w.id });
  await drawn(w.tabs[0].id);
  await fitWindow(w.id).catch(() => {});
  await keepMinimized(w.id);
  stayDown(w.id);
  claimed.add(w.tabs[0].id);
  await markOurs(w.tabs[0].id);
  chrome.tabs.update(w.tabs[0].id, { autoDiscardable: false }).catch(() => {});
  return w.tabs[0].id;
}
// The MCP server opens a profile that isn't running on https://pilot.invalid/wake (.invalid never resolves, so
// nothing goes on the network). Chrome can't open an extension page from outside, so the worker watches for
// that tab instead and turns its window into Claude's minimized window (or just closes it if that exists).
const isWake = (t) => !!t && /^https?:\/\/pilot\.invalid\//.test(t.pendingUrl || t.url || "");
const waking = new Set();
async function handleWake(t) {
  if (!isWake(t) || waking.has(t.id)) return;
  waking.add(t.id);
  connect();
  await serialWin(async () => {
    if (await agentWindowId()) return chrome.tabs.remove(t.id).catch(() => {});
    await chrome.tabs.update(t.id, { url: "about:blank" }).catch(() => {});
    await chrome.storage.local.set({ agentWin: t.windowId });
    await markOurs(t.id);
    await drawn(t.id);
    await chrome.windows.update(t.windowId, { state: "minimized" }).catch(() => {});
    await fitWindow(t.windowId).catch(() => {});
    await keepMinimized(t.windowId);
  }).catch(() => {});
  lastActivity = Date.now(); // a call is coming: don't tidy this window away before it arrives
  waking.delete(t.id);
  chrome.storage.local.set({ lastWake: new Date().toISOString() }).catch(() => {});
}
chrome.tabs.onCreated.addListener(handleWake);
chrome.tabs.onUpdated.addListener((id, info, t) => info.url && handleWake(t));
chrome.tabs.query({}).then(async (ts) => {
  ts.forEach(handleWake); // worker start: it may already be open
  // Phone sizes and emulation belong to a tab: forget those whose tab is gone (Chrome was closed meanwhile).
  const { views = {}, emus = {} } = await chrome.storage.local.get(["views", "emus"]);
  const live = new Set(ts.map((t) => String(t.id)));
  const keep = (o) => Object.fromEntries(Object.entries(o).filter(([id]) => live.has(id)));
  if ([...Object.keys(views), ...Object.keys(emus)].some((id) => !live.has(id))) await chrome.storage.local.set({ views: keep(views), emus: keep(emus) });
}).catch(() => {});

// ---------------- tidy up (close every Chrome window Claude opens once it's done) ----------------
// Every 30 s: Claude's window with only blank tabs closes after 2 idle minutes; after 30 idle minutes Claude's
// leftover pages and sign-in popups close too, and tabs Claude borrowed from the user (tabs_adopt) go back to their
// window. A profile with no window left shuts down; the MCP server opens it again in the background when needed.
let lastActivity = Date.now();
const BLANK_IDLE = 2 * 60000;
const PAGES_IDLE = 30 * 60000;
const isBlank = (t) => {
  const u = t.pendingUrl || t.url || "";
  return !u || u === "about:blank" || /^[a-z]+:\/\/(vivaldi-webui\/)?(newtab|new-tab-page|startpage)/.test(u);
};
async function tidyUp({ force = false, self = 0 } = {}) {
  if (inflight > self || signins.size) return { skipped: "Claude is working" };
  const idle = force ? Infinity : Date.now() - lastActivity;
  if (idle < BLANK_IDLE) return { skipped: "recently used" };
  const win = await agentWindowId();
  const done = [];
  if (win) {
    await oursLoaded;
    const tabs = await chrome.tabs.query({ windowId: win });
    const users = tabs.filter((t) => !isBlank(t) && !isOurs(t));
    if (users.length) {
      // Give the window to the user as it is, without Claude's own tabs. The next call gets a new window.
      if (idle >= PAGES_IDLE || tabs.every((t) => isBlank(t) || users.includes(t))) {
        const { adopted = [] } = await chrome.storage.local.get("adopted");
        await serialWin(async () => {
          await chrome.storage.local.remove("agentWin");
          for (const t of tabs) if (!users.includes(t) && !adopted.includes(t.id)) await chrome.tabs.remove(t.id).catch(() => {});
        });
        done.push(`left window ${win} to the user: ${users.length} of its tabs are not Claude's`);
      }
    } else if (tabs.every(isBlank)) {
      await chrome.windows.remove(win).catch(() => {});
      done.push(`closed Claude's blank window ${win}`);
    } else if (idle >= PAGES_IDLE) {
      const { adopted = [] } = await chrome.storage.local.get("adopted");
      const home = (await chrome.windows.getAll({ windowTypes: ["normal"] })).find((w) => w.id !== win);
      for (const t of tabs) {
        if (adopted.includes(t.id)) {
          if (!home) continue; // nowhere to give it back: leave it where it is
          await chrome.tabs.ungroup(t.id).catch(() => {});
          await chrome.tabs.move(t.id, { windowId: home.id, index: -1 }).catch(() => {});
          done.push(`gave tab ${t.id} back`);
        } else {
          await chrome.tabs.remove(t.id).catch(() => {});
          done.push(`closed tab ${t.id}`);
        }
      }
    }
  }
  if (idle >= PAGES_IDLE && win)
    for (const t of await chrome.tabs.query({}))
      if (t.windowId !== win && (await openedByClaude(t, win))) {
        await chrome.tabs.remove(t.id).catch(() => {});
        done.push(`closed popup ${t.id}`);
      }
  return { done };
}
setInterval(() => tidyUp().catch(() => {}), 30000);

// A popup that one of Claude's tabs opens ("Continue with Google", OAuth) belongs to Claude too. Chrome keeps it in
// its own small window (it can't be moved), so it is minimized right away and Claude may use it.
const popups = new Set(); // known ones: still Claude's after the tab that opened them is closed
async function openedByClaude(t, win) {
  if (t && popups.has(t.id)) return true;
  let id = t && t.openerTabId;
  for (let hops = 0; id && hops < 4; hops++) {
    const o = await chrome.tabs.get(id).catch(() => null);
    if (!o) return false;
    if ((o.windowId === win && isOurs(o)) || popups.has(o.id)) {
      popups.add(t.id);
      return true;
    }
    id = o.openerTabId;
  }
  return false;
}
chrome.tabs.onCreated.addListener(async (t) => {
  if (!t.openerTabId) return;
  await oursLoaded;
  if (ours.has(t.openerTabId)) markOurs(t.id);
  const win = await agentWindowId();
  if (!win || t.windowId === win || !(await openedByClaude(t, win))) return;
  chrome.windows.update(t.windowId, { state: "minimized" }).catch(() => {});
  chrome.tabs.update(t.id, { autoDiscardable: false }).catch(() => {});
});
// Firefox doesn't say which tab opened a popup window here, but it does on this event.
if (chrome.debugger.CANNOT) chrome.webNavigation.onCreatedNavigationTarget.addListener(async (d) => {
  const win = await agentWindowId(), from = await chrome.tabs.get(d.sourceTabId).catch(() => null), t = await chrome.tabs.get(d.tabId).catch(() => null);
  if (!win || !from || !t || (from.windowId !== win && !popups.has(from.id))) return;
  if (t.windowId === win) return;
  popups.add(t.id);
  chrome.windows.update(t.windowId, { state: "minimized" }).catch(() => {});
});

async function agentTab(tabId) {
  if (typeof tabId !== "number") throw new Error("tabId is required (get it from tabs_context or tabs_create)");
  const win = await agentWindowId();
  let t;
  try {
    t = await chrome.tabs.get(tabId);
  } catch (e) {
    throw new Error(`tab ${tabId} does not exist`);
  }
  if (t.windowId !== win) {
    if (await openedByClaude(t, win)) return t; // a sign-in popup from Claude's tab
    throw new Error(`tab ${tabId} is not in Claude's window. Use tabs_adopt to move it there first.`);
  }
  if (!t.active && !vivaldi) await chrome.tabs.update(tabId, { active: true }); // active inside Claude's window only; no focus
  return t;
}

// A page that lands on a blocked site (link, redirect, script) is sent back to a blank page.
async function guardUrl(tabId) {
  const t = await chrome.tabs.get(tabId);
  const why = blockedReason(t.pendingUrl) || blockedReason(t.url);
  if (why) {
    await chrome.tabs.update(tabId, { url: "about:blank" }).catch(() => {});
    throw new Error(why);
  }
}

const DIALOG_OPEN = "An alert/confirm dialog opened on the page. Call handle_dialog to answer it, then continue.";
// A page could look for a fixed attribute name; this one is new every time the worker starts.
const MARK_ATTR = "data-" + Math.random().toString(36).slice(2, 8);

// ---------------- debugger (CDP) ----------------
const dbg = new Map(); // tabId -> state
const attaching = new Map();

let prof = null; // debug: per-call CDP timings when computer({_prof:true})
let profT = 0;
const mark = (label) => prof && prof.push(`@${label} ${Date.now() - profT}`);
function cdp(tabId, method, params = {}, ms = 15000) {
  if (paused) return Promise.reject(new Error(STOPPED));
  const st0 = dbg.get(tabId);
  if (st0) st0.last = Date.now(); // a long command must not look idle
  const t = Date.now();
  const p = withTimeout(chrome.debugger.sendCommand({ tabId }, method, params), ms, method).catch((e) => {
    if (/not attached|detached/i.test(String(e && e.message))) dbg.delete(tabId);
    throw e;
  });
  if (prof) p.finally(() => prof && prof.push(`${method.split(".")[1]}${params.type ? ":" + params.type : ""} ${Date.now() - t}`)).catch(() => {});
  return p;
}

async function attach(tabId) {
  const s = dbg.get(tabId);
  if (s) {
    s.last = Date.now();
    return s;
  }
  if (attaching.has(tabId)) return attaching.get(tabId);
  const p = (async () => {
    await drawn(tabId);
    try {
      await chrome.debugger.attach({ tabId }, "1.3");
    } catch (e) {
      if (!/already attached/i.test(String(e && e.message))) throw e;
      await chrome.debugger.detach({ tabId }).catch(() => {}); // only ever detaches OUR session, never another tool's
      await chrome.debugger.attach({ tabId }, "1.3");
    }
    if (paused) {
      await chrome.debugger.detach({ tabId }).catch(() => {});
      throw new Error(STOPPED);
    }
    const st = { last: Date.now(), console: [], net: new Map(), netOrder: [], dialog: null, runtime: false };
    dbg.set(tabId, st);
    // No Runtime.enable here: it is turned on only when Claude reads the console, and Chrome then replays the
    // earlier messages.
    await Promise.all(["Page.enable", "Network.enable", "Log.enable"].map((m) => cdp(tabId, m).catch(() => {})));
    const ft = await cdp(tabId, "Page.getFrameTree").catch(() => null);
    if (ft && ft.frameTree) st.mainFrame = ft.frameTree.frame.id;
    await cdp(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
    // The page keeps the real window's size, so layouts look the way they do for the user.
    // Only resize_window, or a very small window, gets an emulated viewport.
    const v = await viewOverride(tabId);
    let m = await layout(tabId).catch(() => ({ cw: 0, ch: 0 }));
    const tw = await chrome.tabs.get(tabId).then((t) => chrome.windows.get(t.windowId)).catch(() => null);
    const isPopup = !!tw && tw.type === "popup";
    if (v || (!isPopup && (m.cw < MIN_NATURAL.width || m.ch < MIN_NATURAL.height))) {
      const e = v || { ...ROOMY };
      await applyView(tabId, e);
      m = await layout(tabId).catch(() => ({ cw: e.width, ch: e.height }));
    }
    await reapplyEmu(tabId);
    st.frame = frameFor(m.cw, m.ch);
    st.mouse = { x: Math.round(m.cw / 2), y: Math.round(m.ch / 2) };
    return st;
  })();
  attaching.set(tabId, p);
  try {
    return await p;
  } finally {
    attaching.delete(tabId);
  }
}

const pushCap = (arr, item, cap = 500) => {
  arr.push(item);
  if (arr.length > cap) arr.splice(0, arr.length - cap);
};
const fmtArg = (a) => (a.value !== undefined ? (typeof a.value === "string" ? a.value : JSON.stringify(a.value)) : a.description || a.type);

chrome.debugger.onEvent.addListener(({ tabId }, method, p) => {
  const s = dbg.get(tabId);
  if (!s) return;
  if (method === "Runtime.consoleAPICalled") {
    pushCap(s.console, { level: p.type, text: (p.args || []).map(fmtArg).join(" "), ts: Date.now() });
  } else if (method === "Runtime.exceptionThrown") {
    const d = p.exceptionDetails || {};
    pushCap(s.console, { level: "error", text: (d.exception && d.exception.description) || d.text, ts: Date.now() });
  } else if (method === "Log.entryAdded") {
    pushCap(s.console, { level: p.entry.level, text: p.entry.text + (p.entry.url ? ` (${p.entry.url})` : ""), ts: Date.now() });
  } else if (method === "Network.requestWillBeSent") {
    const e = { requestId: p.requestId, method: p.request.method, url: p.request.url, type: p.type, ts: Date.now(), reqHeaders: p.request.headers, postData: p.request.postData ? String(p.request.postData).slice(0, 20000) : undefined, hasPostData: !!p.request.hasPostData };
    s.net.set(p.requestId, e);
    s.netOrder.push(p.requestId);
    if (s.netOrder.length > 1000) for (const old of s.netOrder.splice(0, s.netOrder.length - 1000)) s.net.delete(old);
  } else if (method === "Network.responseReceived") {
    const e = s.net.get(p.requestId);
    if (e) Object.assign(e, { status: p.response.status, mimeType: p.response.mimeType, resHeaders: p.response.headers });
  } else if (method === "Network.loadingFinished") {
    const e = s.net.get(p.requestId);
    if (e) e.doneAt = Date.now();
  } else if (method === "Network.loadingFailed") {
    const e = s.net.get(p.requestId);
    if (e) Object.assign(e, { failed: p.errorText, doneAt: Date.now() });
  } else if (method === "Page.frameRequestedNavigation" || method === "Page.frameScheduledNavigation") {
    if (!s.mainFrame || p.frameId === s.mainFrame) s.navReqAt = Date.now();
  } else if (method === "Page.frameStartedLoading") {
    if (!s.mainFrame || p.frameId === s.mainFrame) s.loadStartAt = Date.now();
  } else if (method === "Page.frameStoppedLoading") {
    if (!s.mainFrame || p.frameId === s.mainFrame) s.loadStopAt = Date.now();
  } else if (method === "Page.frameNavigated") {
    if (p.frame && !p.frame.parentId) {
      s.mainFrame = p.frame.id;
      s.used = false;
    }
  } else if (method === "Page.javascriptDialogOpening") {
    s.dialog = { type: p.type, message: p.message, defaultPrompt: p.defaultPrompt };
    for (const f of s.dialogWaiters || []) f();
  } else if (method === "Page.javascriptDialogClosed") {
    if (s.dialog && s.dialog.type !== "beforeunload" && !s.answering) s.lostDialog = { type: s.dialog.type, ok: !!p.result, at: Date.now() };
    s.dialog = null;
  }
  // wake anything waiting for the page to start/finish loading (see waitNav)
  if (s.waiters && s.waiters.length && /^Page\.(frame(Requested|Scheduled)Navigation|frameStartedLoading|frameStoppedLoading|frameNavigated|loadEventFired|javascriptDialogOpening)$/.test(method))
    for (const w of [...s.waiters]) w();
});
chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  dbg.delete(tabId);
  if (reason === "canceled_by_user") setPaused(true); // The user pressed Cancel on Chrome's yellow bar: that's a Stop
});
// Our own detach doesn't fire onDetach, so forget the tab's state here (else the next call uses a dead session).
function detach(tabId) {
  dbg.delete(tabId);
  return chrome.debugger.detach({ tabId }).catch(() => {});
}
chrome.tabs.onRemoved.addListener(async (tabId) => {
  dbg.delete(tabId);
  navFail.delete(tabId);
  popups.delete(tabId);
  if (ours.delete(tabId)) saveOurs();
  const { views = {}, emus = {}, adopted = [] } = await chrome.storage.local.get(["views", "emus", "adopted"]);
  if (!(tabId in views) && !(tabId in emus) && !adopted.includes(tabId)) return;
  delete views[tabId];
  delete emus[tabId];
  await chrome.storage.local.set({ views, emus, adopted: adopted.filter((id) => id !== tabId) });
});
setInterval(() => {
  for (const [tabId, s] of [...dbg]) if (!busyTabs.has(tabId) && Date.now() - s.last > IDLE_DETACH_MS) detach(tabId);
}, 60000);

async function ready(tabId, allowDialog = false, leaving = false) {
  await pausedLoaded;
  if (paused) throw new Error(STOPPED);
  const t = await agentTab(tabId);
  const why = !leaving && (blockedReason(t.pendingUrl) || blockedReason(t.url));
  if (why) throw new Error(why);
  const s = await attach(tabId);
  s.url = t.url;
  if (s.dialog && !allowDialog) throw new Error(`A ${s.dialog.type} dialog is open: "${s.dialog.message}". Call handle_dialog first.`);
  return s;
}

async function layout(tabId) {
  const m = await cdp(tabId, "Page.getLayoutMetrics");
  const vp = m.cssVisualViewport || m.visualViewport;
  return { cw: Math.round(vp.clientWidth), ch: Math.round(vp.clientHeight) };
}
// Screenshot frame: the viewport scaled down to fit FRAME_MAX (fk = CSS px per frame px).
// Coordinates Claude sends are in this frame; they're converted to CSS px before input is sent.
function frameFor(cw, ch) {
  const fk = Math.max(1, cw / FRAME_MAX_W, ch / FRAME_MAX_H);
  return { fk, W: Math.round(cw / fk), H: Math.round(ch / fk), cw, ch };
}
const fkOf = (tabId) => ((dbg.get(tabId) || {}).frame || { fk: 1 }).fk;
const toCss = (tabId, xy) => xy.map((v) => Number(v) * fkOf(tabId));
const toFrame = (tabId, xy) => xy.map((v) => Math.round(Number(v) / fkOf(tabId)));

// ---------------- in-page operations (isolated world) ----------------
// Serialized into the page, so it must be self-contained.
function pageOp(op, arg) {
  try {
    // Password, one-time-code and card fields: Pilot never types into them (see SECRET_FIELD).
    const isSecretField = (el) => {
      if (!el || !(el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return false;
      if ((el.type || "").toLowerCase() === "password") return true;
      const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
      if (/(current-password|new-password|one-time-code|cc-number|cc-csc|cc-exp)/.test(ac)) return true;
      const ids = `${el.name || ""} ${el.id || ""}`;
      if (/passw(or)?d|(?<![a-z])(pwd|otp|totp|2fa|mfa|cvv|cvc|pin)(?![a-z])|one.?time|security.?code|verification.?code/i.test(ids)) return true;
      const sec = getComputedStyle(el).getPropertyValue("-webkit-text-security");
      return !!sec && sec !== "none";
    };
    const R = (self.__cbReg = self.__cbReg || { map: new Map(), rev: new WeakMap(), next: 1 });
    const refOf = (el) => {
      let id = R.rev.get(el);
      if (!id) {
        id = "ref_" + R.next++;
        R.rev.set(el, id);
        R.map.set(id, new WeakRef(el));
      }
      return id;
    };
    const byRef = (ref) => {
      const w = R.map.get(String(ref));
      const el = w && w.deref();
      if (!el || !el.isConnected) throw new Error(`${ref} not found (the page changed). Call read_page or find again.`);
      return el;
    };
    const clean = (s, n = 100) => (s || "").replace(/\s+/g, " ").trim().slice(0, n);
    const visible = (el) => {
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    // Skip a subtree only when nothing inside can show. Zero-size wrappers (portals for dropdowns, menus,
    // popovers) and visibility:hidden parents can still hold visible children, so walk into those.
    const skipSubtree = (el) => getComputedStyle(el).display === "none" || (!el.firstElementChild && !el.shadowRoot);
    const TAG = {
      A: "link", BUTTON: "button", SELECT: "combobox", TEXTAREA: "textbox", IMG: "img", NAV: "navigation", MAIN: "main",
      HEADER: "banner", FOOTER: "contentinfo", ASIDE: "complementary", FORM: "form", UL: "list", OL: "list", LI: "listitem",
      TABLE: "table", TR: "row", TD: "cell", TH: "columnheader", DIALOG: "dialog", SUMMARY: "button", H1: "heading",
      H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading", LABEL: "label", ARTICLE: "article",
      SECTION: "region", IFRAME: "iframe", VIDEO: "video", AUDIO: "audio", OPTION: "option",
    };
    const INTERACTIVE = new Set(["link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "slider", "switch", "tab",
      "menuitem", "menuitemcheckbox", "menuitemradio", "option", "file", "listbox", "spinbutton", "treeitem"]);
    const role = (el) => {
      const r = el.getAttribute("role");
      if (r) return r.split(" ")[0];
      if (el.tagName === "A" && !el.hasAttribute("href")) return null;
      if (el.tagName === "INPUT") {
        const t = (el.type || "text").toLowerCase();
        const m = { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button",
          range: "slider", search: "searchbox", file: "file", hidden: null, number: "spinbutton" };
        return t in m ? m[t] : "textbox";
      }
      if (el.isContentEditable && el.hasAttribute("contenteditable")) return "textbox";
      return TAG[el.tagName] || null;
    };
    const interactive = (el, r) => INTERACTIVE.has(r) || el.hasAttribute("onclick") || (el.hasAttribute("tabindex") && el.tabIndex >= 0);
    const nameOf = (el) => {
      const lb = el.getAttribute("aria-labelledby");
      if (lb) {
        const t = lb.split(/\s+/).map((id) => (document.getElementById(id) || {}).innerText || "").join(" ");
        if (clean(t)) return clean(t);
      }
      const a = el.getAttribute("aria-label");
      if (a) return clean(a);
      if (el.labels && el.labels.length) return clean(el.labels[0].innerText);
      const alt = el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder");
      if (["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return clean(alt || el.name || "");
      return clean(el.innerText || alt || "");
    };
    const frameIdOf = (el) => {
      try {
        return chrome.runtime.getFrameId(el);
      } catch (e) {
        return -1;
      }
    };
    const describe = (el, r) => {
      let line = `${r} ${JSON.stringify(nameOf(el))} [${refOf(el)}]`;
      if (el.tagName === "IFRAME" || el.tagName === "FRAME") {
        const f = frameIdOf(el);
        line += ` src="${(el.src || "").slice(0, 100)}"` + (f > 0 ? ` frame=${f} (its content is listed under "frame ${f}")` : "");
      }
      if (el.tagName === "A" && el.href) line += ` href="${el.href.slice(0, 120)}"`;
      if (/^H[1-6]$/.test(el.tagName)) line += ` level=${el.tagName[1]}`;
      if (["textbox", "searchbox", "spinbutton", "combobox"].includes(r) && "value" in el && el.value)
        line += ` value=${JSON.stringify(
          isSecretField(el) ? "•••" : clean(el.value, 60))}`;
      if ((r === "checkbox" || r === "radio" || r === "switch") && "checked" in el) line += el.checked ? " checked" : " unchecked";
      if (el.disabled) line += " disabled";
      return line;
    };
    const kids = (el) => {
      const out = [...el.children];
      if (el.shadowRoot) out.push(...el.shadowRoot.children);
      return out;
    };
    const ownText = (el) => clean([...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(" "), 150);

    if (op === "tree") {
      const onlyInteractive = arg.filter === "interactive";
      const maxDepth = arg.depth || 15;
      const maxChars = arg.maxChars || 50000;
      const lines = [];
      let size = 0;
      let truncated = false;
      const add = (d, s) => {
        if (size > maxChars) return (truncated = true);
        const l = "  ".repeat(d) + "- " + s;
        lines.push(l);
        size += l.length + 1;
      };
      const walk = (el, d) => {
        if (d > maxDepth) return;
        if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD"].includes(el.tagName)) return;
        if (!visible(el)) {
          if (skipSubtree(el)) return;
          for (const c of kids(el)) walk(c, d); // invisible wrapper: list what shows inside it
          return;
        }
        const r = role(el);
        const inter = interactive(el, r);
        let shown = false;
        if (inter) {
          add(d, describe(el, r || "clickable"));
          shown = true;
        } else if (!onlyInteractive && r && r !== "listitem" && r !== "row" && r !== "cell" && r !== "label") {
          add(d, describe(el, r));
          shown = true;
        } else if (!onlyInteractive) {
          const t = ownText(el);
          if (t) add(d, `text ${JSON.stringify(t)}`);
        }
        if (inter && ["link", "button"].includes(r)) return; // its text is already in the name
        for (const c of kids(el)) walk(c, shown ? d + 1 : d);
      };
      const root = arg.refId ? byRef(arg.refId) : document.body || document.documentElement;
      walk(root, 0);
      return {
        url: location.href,
        title: document.title,
        viewport: { width: innerWidth, height: innerHeight, scrollY: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight },
        lines,
        truncated,
      };
    }
    if (op === "find") {
      // Natural-language search ("search bar", "login button", "زرار تسجيل الدخول", "second product title"):
      // the query is split into concepts (with synonyms, English + Arabic), role hints, position and order
      // words; every visible element is scored on its name, attributes and text.
      const norm = (s) => String(s || "").normalize("NFKC").toLowerCase()
        .replace(/[\u064B-\u065F\u0670\u0640]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
      const split = (s) => norm(String(s || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\-./#:]+/g, " "));
      const TEXTY = ["textbox", "searchbox", "combobox", "spinbutton"];
      const SYN = [
        ["search", "find", "lookup", "query", "بحث", "ابحث", "سيرش"],
        ["log in", "login", "sign in", "signin", "تسجيل الدخول", "دخول"],
        ["sign up", "signup", "register", "create account", "join", "get started", "انشاء حساب", "حساب جديد", "سجل"],
        ["log out", "logout", "sign out", "signout", "تسجيل الخروج", "خروج"],
        ["close", "dismiss", "×", "✕", "اغلاق", "قفل"],
        ["menu", "hamburger", "navigation", "nav", "القائمه", "قائمه", "منيو"],
        ["cart", "basket", "bag", "السله", "سله"],
        ["checkout", "buy", "purchase", "pay", "شراء", "دفع"],
        ["submit", "send", "publish", "post", "ارسال", "نشر", "ابعت"],
        ["next", "continue", "proceed", "التالي", "متابعه", "استمرار"],
        ["back", "previous", "prev", "رجوع", "السابق"],
        ["email", "e-mail", "mail", "البريد", "الايميل", "ايميل"],
        ["password", "passcode", "كلمه المرور", "كلمه السر", "الباسورد"],
        ["phone", "mobile", "tel", "telephone", "الهاتف", "الجوال", "الموبايل", "رقم"],
        ["username", "user name", "اسم المستخدم"],
        ["name", "الاسم", "اسم"],
        ["settings", "preferences", "gear", "الاعدادات", "اعدادات"],
        ["profile", "account", "avatar", "الملف الشخصي", "حسابي", "بروفايل"],
        ["home", "homepage", "الرئيسيه"],
        ["delete", "remove", "trash", "حذف", "مسح", "شيل"],
        ["edit", "modify", "pencil", "تعديل", "تغيير"],
        ["save", "حفظ"],
        ["cancel", "الغاء"],
        ["ok", "okay", "confirm", "accept", "agree", "allow", "موافق", "تاكيد", "قبول"],
        ["decline", "reject", "deny", "رفض"],
        ["like", "heart", "favorite", "favourite", "اعجاب", "لايك"],
        ["comment", "reply", "تعليق", "رد"],
        ["share", "repost", "مشاركه", "شير"],
        ["download", "تحميل", "تنزيل"],
        ["upload", "attach", "choose file", "رفع", "ارفاق"],
        ["play", "تشغيل"],
        ["pause", "stop", "ايقاف"],
        ["more", "options", "...", "…", "⋯", "overflow", "المزيد"],
        ["notifications", "alerts", "bell", "الاشعارات", "التنبيهات"],
        ["messages", "message", "chat", "inbox", "dm", "الرسائل", "رساله", "رسايل"],
        ["filter", "filters", "فلتر", "تصفيه"],
        ["sort", "ترتيب"],
        ["language", "اللغه"],
        ["follow", "تابع"],
        ["subscribe", "اشترك", "اشتراك"],
        ["price", "cost", "السعر", "سعر"],
        ["quantity", "qty", "الكميه"],
        ["date", "calendar", "التاريخ"],
        ["address", "العنوان"],
        ["first name", "given name", "الاسم الاول"],
        ["last name", "surname", "family name", "اسم العائله"],
        ["cookies", "cookie", "consent"],
      ].map((g) => g.map(norm));
      const ROLES = {
        button: ["button"], buttons: ["button"], btn: ["button"], cta: ["button", "link"], link: ["link"], links: ["link"],
        field: TEXTY, input: TEXTY, box: TEXTY, textbox: TEXTY, textarea: ["textbox"], bar: ["searchbox", "textbox", "navigation", "toolbar"],
        checkbox: ["checkbox", "switch"], toggle: ["switch", "checkbox", "button"], switch: ["switch", "checkbox"], radio: ["radio"],
        dropdown: ["combobox", "listbox", "button"], select: ["combobox", "listbox"], tab: ["tab"], tabs: ["tab"],
        image: ["img"], img: ["img"], picture: ["img"], photo: ["img"], icon: ["img", "button", "link"], logo: ["img", "link"],
        heading: ["heading"], title: ["heading"], headline: ["heading"], dialog: ["dialog"], modal: ["dialog"], popup: ["dialog"],
        slider: ["slider"], video: ["video"], table: ["table"], item: ["listitem", "option", "menuitem", "article"],
        option: ["option", "menuitem"], card: ["article", "listitem"],
        زر: ["button"], زرار: ["button"], رابط: ["link"], لينك: ["link"], خانه: TEXTY, حقل: TEXTY, صوره: ["img"], ايقونه: ["img", "button"],
      };
      const STOP = new Set(["the", "a", "an", "to", "of", "for", "on", "in", "at", "with", "and", "or", "that", "this", "which", "is",
        "are", "my", "your", "its", "it", "page", "element", "please", "containing", "contains", "called", "named", "labeled",
        "labelled", "says", "saying", "text", "where", "near", "inside", "under", "area", "section", "في", "علي", "من", "اللي", "الي", "بتاع", "بتاعه"]);
      const POS = { top: "top", header: "top", upper: "top", فوق: "top", اعلي: "top", bottom: "bottom", footer: "bottom", lower: "bottom",
        تحت: "bottom", اسفل: "bottom", left: "left", شمال: "left", يسار: "left", right: "right", يمين: "right" };
      const ORD = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, fifth: 5, last: -1,
        اول: 1, تاني: 2, ثاني: 2, تالت: 3, ثالث: 3, اخر: -1, الاخير: -1 };
      let q = norm(arg.query).trim();
      const fullQ = q.replace(/["“”]/g, "");
      const concepts = [];
      q = q.replace(/["“”]([^"“”]{2,})["“”]/g, (_, p) => { concepts.push({ alts: [p.trim()], w: 1.6, phrase: true }); return " "; });
      for (const g of SYN)
        for (const alt of g.filter((a) => a.includes(" ")).sort((a, b) => b.length - a.length))
          if (q.includes(alt)) { concepts.push({ alts: g, w: 1 }); q = q.replace(alt, " "); break; }
      const roleHints = new Set();
      let pos = null;
      let ord = 0;
      for (let w of q.split(/[\s,;!?()[\]{}|]+/).filter(Boolean)) {
        if (/^ال[\u0600-\u06FF]{3,}/.test(w) && !SYN.some((g) => g.includes(w))) w = w.slice(2);
        if (w in ORD) { ord = ORD[w]; continue; }
        if (w in POS) { pos = POS[w]; continue; }
        if (ROLES[w]) { ROLES[w].forEach((r) => roleHints.add(r)); concepts.push({ alts: [w], w: 0.35, roleWord: true }); continue; }
        if (STOP.has(w)) continue;
        const g = SYN.find((g) => g.includes(w));
        concepts.push({ alts: g || [...new Set([w, w.length > 4 && /[a-z][^s]s$/.test(w) ? w.slice(0, -1) : w])], w: 1 });
      }
      const real = concepts.filter((c) => !c.roleWord);
      const has = (x) => concepts.some((c) => c.alts.includes(x));
      const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const wordRe = new Map();
      const whole = (alt, s) => {
        let re = wordRe.get(alt);
        if (!re) wordRe.set(alt, (re = new RegExp(`(^|[^\\p{L}\\p{N}])${reEsc(alt)}($|[^\\p{L}\\p{N}])`, "u")));
        return re.test(s);
      };
      const fieldScore = (alt, s, wWhole, wSub) => (!s || !s.includes(alt) ? 0 : whole(alt, s) ? wWhole : alt.length < 3 ? 0 : wSub);
      const CONTAINERS = new Set(["form", "main", "region", "navigation", "list", "table", "article", "group", "dialog", "banner",
        "contentinfo", "complementary", "menu", "listbox", "tablist", "toolbar", "search"]);
      const vw = innerWidth, vh = innerHeight;
      const docH = Math.max(document.documentElement.scrollHeight, vh);
      const cands = [];
      const walk = (el) => {
        if (cands.length > 8000) return;
        if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD"].includes(el.tagName)) return;
        if (!visible(el)) {
          if (skipSubtree(el)) return;
          for (const c of kids(el)) walk(c);
          return;
        }
        const r = role(el);
        const inter = interactive(el, r);
        const own = inter ? "" : ownText(el);
        const linkedLabel = el.tagName === "LABEL" && el.control; // its field already carries this name
        if (!linkedLabel && (inter || (r && !["listitem", "row", "cell", "label"].includes(r)) || own))
          cands.push({ el, r: r || (inter ? "clickable" : "text"), inter, own, i: cands.length });
        if (el.tagName.toLowerCase() === "svg") return;
        for (const c of kids(el)) walk(c);
      };
      walk(document.body || document.documentElement);
      const out = [];
      for (const c of cands) {
        const el = c.el;
        const name = norm(c.r === "text" ? c.own : nameOf(el));
        const attrs = split(["placeholder", "aria-label", "title", "alt", "id", "name", "type", "autocomplete", "data-testid", "role", "aria-haspopup"]
          .map((a) => el.getAttribute(a) || "").join(" ") + " " + (typeof el.className === "string" ? el.className : "") +
          " " + (el.tagName === "A" && el.getAttribute("href") ? el.getAttribute("href").replace(/^https?:\/\/[^/]+/, "") : ""));
        // a form control's group ("Pizza Size" for the radio "Large")
        let ctx = "";
        if (c.inter && !["link", "clickable"].includes(c.r)) {
          const grp = el.closest("fieldset, [role=group], [role=radiogroup]");
          if (grp) {
            const lg = grp.tagName === "FIELDSET" && grp.querySelector("legend");
            ctx = norm((lg && lg.innerText) || grp.getAttribute("aria-label") || "").slice(0, 80);
          }
        }
        let score = 0;
        let matched = 0;
        for (const k of concepts) {
          let best = 0;
          for (const alt of k.alts) {
            if (!alt) continue;
            if (alt.length === 1 && !/[×✕…⋯]/.test(alt)) continue;
            best = Math.max(best, k.phrase ? (name.includes(alt) ? 45 : 0) : fieldScore(alt, name, 30, 18), fieldScore(alt, attrs, 14, 8), fieldScore(alt, ctx, 14, 7));
          }
          if (best > 0 && !k.roleWord) matched++;
          score += best * k.w;
        }
        if (real.length && !matched) continue;
        if (!real.length && !roleHints.size) continue;
        if (real.length) score += 25 * (matched / real.length) ** 2;
        if (roleHints.size) score += roleHints.has(c.r) ? 35 : c.inter ? -10 : -25;
        if (name && name.replace(/[:*]/g, "").trim() === fullQ) score += 40;
        const t = (el.getAttribute("type") || "").toLowerCase();
        if ((has("email") && t === "email") || (has("password") && t === "password") || (has("phone") && t === "tel")) score += 25;
        if (has("search") && (t === "search" || c.r === "searchbox")) score += 25;
        if (has("submit") && t === "submit") score += 15;
        if (has("menu") && el.hasAttribute("aria-haspopup")) score += 10;
        if (c.inter) score += 12;
        if (CONTAINERS.has(c.r)) score -= 40;
        const rc = el.getBoundingClientRect();
        if (rc.width * rc.height > vw * vh * 0.35) score -= 25;
        if (rc.bottom > 0 && rc.top < vh) score += 4;
        if (pos) {
          const y = rc.top + scrollY;
          const cx = rc.left + rc.width / 2;
          const ok = pos === "top" ? y < 160 : pos === "bottom" ? y > docH - 400 : pos === "left" ? cx < vw * 0.33 : cx > vw * 0.66;
          score += ok ? 22 : -8;
        }
        out.push({ c, score });
      }
      out.sort((a, b) => b.score - a.score || a.c.i - b.c.i);
      if (ord && out.length) {
        // "second button", "last result": among the strong matches of the best match's role, in page order
        const top = out[0];
        const same = out.filter((o) => o.score >= top.score * 0.6 && o.c.r === top.c.r).sort((a, b) => a.c.i - b.c.i);
        const pick = ord === -1 ? same[same.length - 1] : same[ord - 1];
        if (pick) { out.splice(out.indexOf(pick), 1); out.unshift(pick); pick.score = top.score + 1; }
      }
      const best = out.slice(0, 20);
      return {
        url: location.href,
        title: document.title,
        lines: best.map((o) => (o.c.r === "text" ? `text ${JSON.stringify(clean(o.c.own, 120))} [${refOf(o.c.el)}]` : describe(o.c.el, o.c.r))),
        scores: best.map((o) => Math.round(o.score)),
      };
    }
    if (op === "secretVisible") {
      const shown = (el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.width > 2 && r.height > 2 && cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity !== 0;
      };
      for (const el of document.querySelectorAll("input, textarea")) if (isSecretField(el) && shown(el)) return { secret: true };
      return { secret: false };
    }
    if (op === "secretFocus") {
      let el = arg.always || document.hasFocus() ? document.activeElement : null;
      while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      return { secret: isSecretField(el), url: location.href, frame: !!el && /^I?FRAME$/.test(el.tagName) };
    }
    if (op === "secretValues") {
      const out = [];
      for (const el of document.querySelectorAll("input, textarea")) if (isSecretField(el) && el.value && el.value.length > 3) out.push(el.value);
      return { values: out, url: location.href };
    }
    if (op === "frameHere") {
      // The frame under a point, or the one that has the focus (0: this page itself).
      let el = "x" in arg ? document.elementFromPoint(arg.x, arg.y) : document.activeElement;
      while (el && el.shadowRoot) {
        const inner = "x" in arg ? el.shadowRoot.elementFromPoint(arg.x, arg.y) : el.shadowRoot.activeElement;
        if (!inner || inner === el) break;
        el = inner;
      }
      const isFrame = !!el && (el.tagName === "IFRAME" || el.tagName === "FRAME");
      return { frame: isFrame, frameId: isFrame ? frameIdOf(el) : 0, src: isFrame ? el.src : "", secret: isSecretField(el) };
    }
    if (op === "opensTab") {
      let el = arg.ref ? byRef(arg.ref) : document.elementFromPoint(arg.x, arg.y);
      while (!arg.ref && el && el.shadowRoot) {
        const inner = el.shadowRoot.elementFromPoint(arg.x, arg.y);
        if (!inner || inner === el) break;
        el = inner;
      }
      const a = el && el.closest("a[href]");
      const yes = !!a && a.target.toLowerCase() === "_blank" && /^https?:$/.test(a.protocol) && !a.hasAttribute("download");
      self.__cbOpen = null;
      if (yes) {
        // Runs after the page's own click handlers: the page sees a normal click, only the opening is Pilot's.
        const h = (e) => {
          if (e.defaultPrevented) return;
          e.preventDefault();
          self.__cbOpen = a.href;
        };
        addEventListener("click", h, { once: true });
        setTimeout(() => removeEventListener("click", h), 3000);
      }
      return { yes };
    }
    if (op === "openedTab") return { url: self.__cbOpen || null };
    if (op === "fieldInfo") {
      const el = byRef(arg.ref);
      const t = (el.type || "").toLowerCase();
      const NOT_TEXT = ["checkbox", "radio", "file", "submit", "button", "reset", "image", "range", "color", "hidden", "date",
        "time", "datetime-local", "month", "week"];
      return {
        tag: el.tagName.toLowerCase(),
        type: t,
        check: el.tagName === "INPUT" && (t === "checkbox" || t === "radio"),
        checked: !!el.checked,
        text: el.tagName === "TEXTAREA" || el.isContentEditable || (el.tagName === "INPUT" && !NOT_TEXT.includes(t)),
        value: "value" in el ? el.value : el.textContent,
        secret: isSecretField(el),
      };
    }
    if (op === "text") {
      let root = document.querySelector("article, main, [role=main]") || document.body;
      let text = root ? root.innerText : "";
      if (root !== document.body && text.length < 300) text = document.body.innerText;
      text = text.replace(/\n{3,}/g, "\n\n");
      return { url: location.href, title: document.title, text: text.slice(0, arg.maxChars || 50000), truncated: text.length > (arg.maxChars || 50000) };
    }
    if (op === "rect") {
      const el = byRef(arg.ref);
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), width: Math.round(r.width), height: Math.round(r.height) };
    }
    if (op === "form") {
      const el = byRef(arg.ref);
      const v = arg.value;
      if (el.tagName === "SELECT" && el.multiple && Array.isArray(v)) {
        const wants = v.map((x) => String(x).toLowerCase());
        for (const o of el.options) o.selected = wants.includes(o.value.toLowerCase()) || wants.includes(clean(o.text).toLowerCase());
      } else if (el.tagName === "SELECT") {
        const want = String(Array.isArray(v) ? v[0] : v).toLowerCase();
        const opt = [...el.options].find((o) => o.value.toLowerCase() === want || clean(o.text).toLowerCase() === want);
        if (!opt) throw new Error(`no option "${v}". Options: ${[...el.options].map((o) => clean(o.text, 40)).join(" | ")}`);
        el.value = opt.value;
      } else if (el.type === "checkbox" || el.type === "radio") {
        const want = v === true || v === "true" || v === 1 || v === "1" || v === "on";
        if (el.checked !== want) el.click();
        return { ok: true, checked: el.checked };
      } else if (!["INPUT", "TEXTAREA"].includes(el.tagName) && !el.isContentEditable) {
        throw new Error(`${arg.ref} is a <${el.tagName.toLowerCase()}>, not a form field. Use find or read_page to get the field's own ref.`);
      } else if (el.isContentEditable) {
        el.focus();
        el.textContent = String(v);
      } else {
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value").set.call(el, String(v));
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, value: "value" in el ? el.value : el.textContent };
    }
    if (op === "mark") {
      byRef(arg.ref).setAttribute(arg.attr, arg.token);
      return { ok: true };
    }
    if (op === "focusRef") {
      const el = byRef(arg.ref);
      const editable = ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || el.isContentEditable;
      if (editable && document.activeElement !== el) el.focus();
      return { focused: document.activeElement === el };
    }
    if (op === "frameIndex") {
      // Which of the parent's window.frames[] is this frame (cross-origin safe).
      try {
        for (let i = 0; i < parent.frames.length; i++) if (parent.frames[i] === window) return { index: i };
      } catch (e) {}
      return { index: -1 };
    }
    if (op === "frameOffset") {
      // Where the content box of the child frame arg.childFrameId sits in this frame's viewport.
      const all = [];
      const collect = (root) => {
        for (const el of root.querySelectorAll("*")) {
          if (el.tagName === "IFRAME" || el.tagName === "FRAME") all.push(el);
          if (el.shadowRoot) collect(el.shadowRoot);
        }
      };
      collect(document);
      let el = null;
      if (arg.index >= 0 && window.frames[arg.index]) el = all.find((f) => f.contentWindow === window.frames[arg.index]) || null;
      if (!el) el = all.find((f) => frameIdOf(f) === arg.childFrameId) || null;
      if (!el && arg.childUrl) {
        // Fallback: match by the frame's URL (or origin) when getFrameId can't see it.
        const norm = (u) => { try { return new URL(u, location.href).href; } catch (e) { return ""; } };
        const origin = (u) => { try { return new URL(u, location.href).origin; } catch (e) { return ""; } };
        const byUrl = all.filter((f) => norm(f.src) === norm(arg.childUrl));
        const byOrigin = all.filter((f) => origin(f.src) === origin(arg.childUrl));
        el = byUrl.length === 1 ? byUrl[0] : byOrigin.length === 1 ? byOrigin[0] : null;
      }
      if (!el) {
        let why = "";
        try { why = typeof chrome.runtime.getFrameId + " " + all.map((f) => chrome.runtime.getFrameId(f)).join(","); } catch (e) { why = String(e && e.message); }
        throw new Error(`iframe element not found in its parent frame (debug: ${why})`);
      }
      el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { x: r.left + el.clientLeft + parseFloat(cs.paddingLeft || 0), y: r.top + el.clientTop + parseFloat(cs.paddingTop || 0) };
    }
    const toFiles = (list) =>
      list.map((f) => {
        const bin = atob(f.data);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return new File([bytes], f.name, { type: f.mimeType || "application/octet-stream" });
      });
    if (op === "setFiles") {
      const el = byRef(arg.ref);
      if (!(el instanceof HTMLInputElement) || el.type !== "file") throw new Error(`${arg.ref} is not a file input`);
      const dt = new DataTransfer();
      for (const f of toFiles(arg.files)) dt.items.add(f);
      el.files = dt.files;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, files: [...el.files].map((f) => f.name) };
    }
    if (op === "drop") {
      const el = document.elementFromPoint(arg.x, arg.y);
      if (!el) throw new Error("nothing at that coordinate");
      const dt = new DataTransfer();
      for (const f of toFiles(arg.files)) dt.items.add(f);
      const o = { bubbles: true, cancelable: true, clientX: arg.x, clientY: arg.y, dataTransfer: dt };
      el.dispatchEvent(new DragEvent("dragenter", o));
      el.dispatchEvent(new DragEvent("dragover", o));
      el.dispatchEvent(new DragEvent("drop", o));
      return { ok: true, target: el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") };
    }
    if (op === "unmark") {
      const el = document.querySelector(`[${arg.attr}="${arg.token}"]`);
      if (el) el.removeAttribute(arg.attr);
      return { ok: true };
    }
    throw new Error("unknown op " + op);
  } catch (e) {
    return { __error: String((e && e.message) || e) };
  }
}

// Refs: "ref_12" lives in the main frame, "ref_7-3" is ref_3 inside frame 7 (an iframe).
function parseRef(ref) {
  const m = /^ref_(?:(\d+)-)?(\d+)$/.exec(String(ref || "").trim());
  if (!m) throw new Error(`bad ref "${ref}" (expected like ref_12 or ref_7-3)`);
  return { frameId: m[1] ? Number(m[1]) : 0, local: "ref_" + m[2] };
}
const frameRefs = (s, frameId) => (frameId ? s.replace(/\[ref_(\d+)\]/g, `[ref_${frameId}-$1]`) : s);

async function page(tabId, op, arg = {}, frameId = 0, world = "ISOLATED") {
  if (paused) throw new Error(STOPPED);
  if (frameId) {
    const f = await chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => null);
    const why = f && blockedReason(f.url);
    if (why) throw new Error(why);
  }
  const res = await untilDialog(
    tabId,
    withTimeout(chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func: pageOp, args: [op, arg], world }), 20000, "page script")
  );
  if (res && res.dialog) throw new Error(DIALOG_OPEN);
  const [r] = res;
  if (!r) throw new Error("could not run in this page");
  if (r.result && r.result.__error) throw new Error(r.result.__error);
  return r.result;
}

// Same op in every frame (main + iframes). Frames that refuse injection are skipped.
async function pageAll(tabId, op, arg = {}) {
  if (paused) throw new Error(STOPPED);
  // Frames from banks/payment sites (an embedded PayPal checkout...) are left out of what Claude reads.
  const frames = (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null)) || [];
  const hidden = new Set(frames.filter((f) => f.frameId && blockedReason(f.url)).map((f) => f.frameId));
  const res = await untilDialog(
    tabId,
    withTimeout(chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func: pageOp, args: [op, arg] }), 25000, "page script")
  );
  if (res && res.dialog) throw new Error(DIALOG_OPEN);
  return res
    .filter((r) => r && r.result && !r.result.__error && !hidden.has(r.frameId))
    .sort((a, b) => a.frameId - b.frameId)
    .map((r) => ({ frameId: r.frameId, ...r.result }));
}

// Typing, pasting or dropping text: never into a password, code or card field (localhost test logins excepted).
async function noSecretFocus(tabId) {
  if (chrome.debugger.focusedFrame) {
    // Firefox: a minimized window never "has the focus", so ask the frame that would get the keys.
    const f = await page(tabId, "secretFocus", { always: true }, await chrome.debugger.focusedFrame(tabId)).catch((e) => (/could not run|permission/i.test(String(e && e.message)) ? {} : Promise.reject(e)));
    if (f.secret && !isLocalDev(f.url)) throw new Error(SECRET_FIELD);
    return;
  }
  // Asks who is active in the page, not who "has the focus": a minimized window may say that nobody has it, and the keys
  // would still land in the field. Goes from iframe to iframe; when it can't tell which one is active, a password field
  // in any of them counts.
  for (let f = 0, i = 0; i < 8; i++) {
    const r = await page(tabId, "secretFocus", { always: true }, f).catch(() => null);
    if (!r) break;
    if (r.secret && !isLocalDev(r.url)) throw new Error(SECRET_FIELD);
    if (!r.frame) return;
    const h = await page(tabId, "frameHere", {}, f).catch(() => null);
    if (!h || !(h.frameId > 0)) break;
    f = h.frameId;
  }
  const seen = await pageAll(tabId, "secretFocus", { always: true }).catch((e) => {
    if (/error page|cannot access|cannot be scripted|could not run/i.test(String(e && e.message))) return []; // no page to type into
    throw e;
  });
  for (const f of seen) if (f.secret && !isLocalDev(f.url)) throw new Error(SECRET_FIELD);
}
// A bank or payment page embedded in another page: no clicks (xy) and no typing (focus) there either.
async function bankFrame(tabId, xy) {
  const frames = (await chrome.webNavigation.getAllFrames({ tabId }).catch(() => null)) || [];
  const bad = frames.filter((f) => f.frameId && blockedReason(f.url));
  if (!bad.length) return;
  const h = await page(tabId, "frameHere", xy ? { x: xy[0], y: xy[1] } : {});
  if (!h.frame) return;
  const hit = bad.find((f) => f.frameId === h.frameId) || (h.frameId < 0 && bad.find((f) => hostOf(f.url) === hostOf(h.src)));
  if (hit) throw new Error(blockedReason(hit.url));
}

// Center of a ref in MAIN viewport CSS coordinates (adds iframe offsets up the frame chain).
async function refPoint(tabId, ref) {
  const { frameId, local } = parseRef(ref);
  const r = await page(tabId, "rect", { ref: local }, frameId);
  let x = r.x;
  let y = r.y;
  let child = frameId;
  while (child !== 0) {
    const f = await chrome.webNavigation.getFrame({ tabId, frameId: child });
    if (!f || f.parentFrameId < 0) break;
    const { index } = await page(tabId, "frameIndex", {}, child);
    const off = await page(tabId, "frameOffset", { childFrameId: child, childUrl: f.url, index }, f.parentFrameId);
    x += off.x;
    y += off.y;
    child = f.parentFrameId;
  }
  return [Math.round(x), Math.round(y)];
}

// ---------------- input & screenshots ----------------
const MOD = { alt: 1, option: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, shift: 8 };
// "cmd" means the system's main shortcut key: Ctrl on Windows and Linux.
if (!IS_MAC) MOD.meta = MOD.cmd = MOD.command = 2;
const modBits = (m) => (m || "").split("+").reduce((a, k) => a | (MOD[k.trim().toLowerCase()] || 0), 0);
const BUTTONS = { left: 1, right: 2, middle: 4 };

// CSS point for an action: a ref, or a coordinate in the screenshot frame.
async function point(tabId, a) {
  if (a.ref) return refPoint(tabId, a.ref);
  if (Array.isArray(a.coordinate) && a.coordinate.length === 2) return toCss(tabId, a.coordinate);
  throw new Error("give coordinate [x, y] (from the latest screenshot) or ref");
}
// Input (and page scripts) after an action that opens alert()/confirm() don't finish until the dialog is
// closed: stop waiting as soon as one opens, resolving { dialog: true }.
// The user agreed to lose what is in this page. If it comes back from the history, it only counts again once it is used again.
function mayLose(tabId) {
  const func = () => {
    const left = Symbol.for("pilot-left");
    if (window[left] === undefined) addEventListener("beforeunload", (e) => { if (window[left] && e.isTrusted) e.stopImmediatePropagation(); }, true); // the browser itself doesn't ask either
    window[left] = true;
    for (const t of ["mousedown", "keydown"]) addEventListener(t, () => { window[left] = false; }, { capture: true, once: true });
  };
  return Promise.race([chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, world: "MAIN", injectImmediately: true }).catch(() => {}), sleep(3000)]);
}
// Would the page (or a frame in it) ask "Leave site?"? Like the browser: only when something was clicked or typed there.
async function unsaved(tabId) {
  const used = !!(dbg.get(tabId) || {}).used;
  // The page remembers it too, after Pilot was idle or when the user did the typing.
  const ask = (used) => {
    if (!used && (!(navigator.userActivation || {}).hasBeenActive || window[Symbol.for("pilot-left")])) return false;
    const e = document.createEvent("BeforeUnloadEvent");
    e.initEvent("beforeunload", false, true);
    return !window.dispatchEvent(e) || !!e.returnValue;
  };
  const run = (target) => chrome.scripting.executeScript({ target, func: ask, args: [used], world: "MAIN", injectImmediately: true });
  // One frame that goes away meanwhile fails the call for all of them: then ask the page alone.
  const r = await Promise.race([run({ tabId, allFrames: true }).catch(() => run({ tabId })).catch(() => []), sleep(3000).then(() => [])]); // a frozen page never answers
  return r.some((x) => x.result);
}
function input(tabId, method, params, ms) {
  const s = dbg.get(tabId);
  if (s && params.type !== "mouseMoved") s.used = true;
  if (s && s.dialog) return Promise.resolve({ dialog: true });
  return untilDialog(tabId, vivaldi && /^Input\./.test(method) ? inVivaldi(tabId, async () => {
    // Vivaldi gives a page the keyboard only once it was pressed on. A press without a button does that too, and the page doesn't notice.
    if (!/Mouse/.test(method)) for (const type of ["mousePressed", "mouseReleased"]) await cdp(tabId, "Input.dispatchMouseEvent", { type, x: -20, y: -20, button: "none", clickCount: 1 }, 5000).catch(() => {});
    return cdp(tabId, method, params, ms);
  }) : cdp(tabId, method, params, ms));
}
// In Vivaldi all tabs of a window share one keyboard, and it needs a moment to follow a change of tab: what is typed could land in
// another tab that was used meanwhile (two Claude sessions at once). So one action at a time, each with its own tab in front.
let vivTab = null;
let vivAt = 0;
let vivChain = Promise.resolve();
chrome.tabs.onActivated.addListener(({ tabId }) => {
  vivTab = tabId;
  vivAt = Date.now();
});
function vivTurn(fn) {
  if (!vivaldi) return fn();
  const p = vivChain.then(fn);
  // A click that opens a dialog is only answered once the dialog is: don't hold up the other tabs for it.
  vivChain = Promise.race([p.then(() => {}, () => {}), vivChain.then(() => sleep(8000))]);
  return p;
}
const inVivaldi = (tabId, fn) => vivTurn(async () => {
  const t = await chrome.tabs.get(tabId);
  await vivUp(t.windowId);
  if (!t.active) {
    await chrome.tabs.update(tabId, { active: true });
    vivAt = Date.now();
  }
  if (vivTab === tabId || !t.active) await sleep(Math.max(0, vivAt + 300 - Date.now()));
  // Does it draw? If not (just raised, or another window came over it), down and up again wakes it.
  for (let i = 0; i < 3 && !(await draws(tabId)); i++) await rouse(tabId);
  return fn();
});
async function rouse(tabId, force = false) {
  const { windowId } = await chrome.tabs.get(tabId);
  for (const state of ["minimized", "normal"]) {
    await chrome.windows.update(windowId, state === "normal" ? { state, focused: false } : { state }).catch(() => {});
    await sleep(400);
  }
  await paints(windowId, force);
}
// On Linux a window that comes back under one that fills the screen can stay blank in Vivaldi, even in front, until it is asked for
// with the focus. Desktops that hand it the focus anyway lose nothing by that; elsewhere only when a picture failed (force).
async function paints(winId, force) {
  if (!IS_LINUX) return;
  const w = await chrome.windows.get(winId).catch(() => null);
  if (w && (w.focused || force)) await chrome.windows.update(winId, { focused: true }).then(() => sleep(150)).catch(() => {});
}
const draws = (tabId) => ((dbg.get(tabId) || {}).dialog ? true : Promise.race([cdp(tabId, "Runtime.evaluate", { expression: "new Promise((r) => requestAnimationFrame(() => r(1)))", awaitPromise: true }, 3000).then(() => true, () => false), sleep(1500).then(() => false)]));
// Vivaldi stops drawing a minimized window, and clicks then take seconds: there Claude's window stays open while it works.
async function vivUp(winId) {
  const w = await chrome.windows.get(winId).catch(() => null);
  if (w && w.state === "minimized") {
    await chrome.windows.update(winId, { state: "normal", focused: false }).catch(() => {});
    await sleep(300);
    await paints(winId);
  }
  await hasSize(winId);
  keepMinimized(winId);
}
function untilDialog(tabId, p) {
  const s = dbg.get(tabId);
  if (!s) return p;
  if (s.dialog) {
    p.catch(() => {});
    return Promise.resolve({ dialog: true });
  }
  return new Promise((resolve, reject) => {
    let done = false;
    const onDialog = () => !done && ((done = true), resolve({ dialog: true }));
    (s.dialogWaiters = s.dialogWaiters || []).push(onDialog);
    p.then((r) => !done && ((done = true), resolve(r)), (e) => !done && ((done = true), reject(e))).finally(() => {
      s.dialogWaiters = (s.dialogWaiters || []).filter((f) => f !== onDialog);
    });
  });
}
const mouse = (tabId, type, x, y, extra = {}) => input(tabId, "Input.dispatchMouseEvent", { type, x, y, ...extra });

// On Linux a mouse press brings the window up, even a minimized one: put it straight back.
async function tuck(tabId) {
  if (IS_MAC || chrome.debugger.CANNOT) return;
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) return;
  await keepMinimized(t.windowId);
  // It can come up a moment after the press was answered: look again without holding up the answer.
  if (!vivaldi) for (const ms of [150, 500, 1200]) setTimeout(() => keepMinimized(t.windowId), ms);
}

// The pointer moves to the target in a few steps, so hover menus and drag targets on the way react.
async function moveTo(tabId, x, y, extra = {}) {
  const s = dbg.get(tabId) || {};
  const from = s.mouse || { x: x - 40, y: y - 30 };
  const dist = Math.hypot(x - from.x, y - from.y);
  if (dist < 1) return;
  const n = Math.max(2, Math.min(5, Math.round(dist / 150)));
  for (let i = 1; i <= n; i++)
    await mouse(tabId, "mouseMoved", from.x + ((x - from.x) * i) / n, from.y + ((y - from.y) * i) / n, extra);
  s.mouse = { x, y };
}

const touch = (tabId, type, points, modifiers = 0) => input(tabId, "Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y]) => ({ x, y })), modifiers });
async function clickAt(tabId, x, y, button = "left", count = 1, modifiers = 0) {
  if (button === "left" && (dbg.get(tabId) || {}).touch) {
    for (let i = 0; i < count; i++) {
      await touch(tabId, "touchStart", [[x, y]], modifiers);
      await touch(tabId, "touchEnd", [], modifiers);
    }
    return;
  }
  await moveTo(tabId, x, y, { modifiers });
  for (let i = 1; i <= count; i++) {
    await mouse(tabId, "mousePressed", x, y, { button, buttons: BUTTONS[button], clickCount: i, modifiers });
    await mouse(tabId, "mouseReleased", x, y, { button, buttons: 0, clickCount: i, modifiers });
  }
  await tuck(tabId);
}

// On SLOW_HOSTS actions are at least a second apart and capped at 30 a minute per site.
const PACE_GAP_MS = 1000;
const PACE_PER_MIN = 30;
const paceLog = new Map();
async function pace(tabId, url) {
  const h = hostOf(url);
  const s = dbg.get(tabId) || {};
  const since = Date.now() - (s.lastAct || 0);
  if (since < PACE_GAP_MS) await wait(PACE_GAP_MS - since);
  let log = (paceLog.get(h) || []).filter((t) => Date.now() - t < 60000);
  if (log.length >= PACE_PER_MIN) {
    await idle(60000 - (Date.now() - log[0]));
    log = log.filter((t) => Date.now() - t < 60000);
  }
  log.push(Date.now());
  paceLog.set(h, log);
  s.lastAct = Date.now();
}

const KEYS = {
  enter: ["Enter", "Enter", 13, "\r"], return: ["Enter", "Enter", 13, "\r"], tab: ["Tab", "Tab", 9], escape: ["Escape", "Escape", 27],
  esc: ["Escape", "Escape", 27], backspace: ["Backspace", "Backspace", 8], delete: ["Delete", "Delete", 46], space: [" ", "Space", 32, " "],
  arrowup: ["ArrowUp", "ArrowUp", 38], up: ["ArrowUp", "ArrowUp", 38], arrowdown: ["ArrowDown", "ArrowDown", 40], down: ["ArrowDown", "ArrowDown", 40],
  arrowleft: ["ArrowLeft", "ArrowLeft", 37], left: ["ArrowLeft", "ArrowLeft", 37], arrowright: ["ArrowRight", "ArrowRight", 39],
  right: ["ArrowRight", "ArrowRight", 39], home: ["Home", "Home", 36], end: ["End", "End", 35], pageup: ["PageUp", "PageUp", 33],
  pagedown: ["PageDown", "PageDown", 34],
};
for (let i = 1; i <= 12; i++) KEYS["f" + i] = ["F" + i, "F" + i, 111 + i];
const MAC_CMDS = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo" };

async function pressCombo(tabId, combo) {
  const parts = combo.split("+");
  const name = parts.pop();
  const modifiers = modBits(parts.join("+"));
  let def = KEYS[name.toLowerCase()];
  if (!def) {
    if (name.length !== 1) throw new Error(`unknown key "${name}"`);
    const up = name.toUpperCase();
    def = [name, /[a-z]/i.test(name) ? "Key" + up : /[0-9]/.test(name) ? "Digit" + name : "", up.charCodeAt(0), name];
  }
  const [key, code, keyCode, baseText] = def;
  let text = modifiers & (1 | 2 | 4) ? undefined : baseText;
  if (text && modifiers & 8 && text.length === 1) text = text.toUpperCase();
  const low = name.toLowerCase();
  const commands = modifiers & (IS_MAC ? 4 : 2) && MAC_CMDS[low] ? [modifiers & 8 && low === "z" ? "redo" : MAC_CMDS[low]] : undefined;
  await input(tabId, "Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", modifiers, key, code, windowsVirtualKeyCode: keyCode, text, unmodifiedText: text, commands });
  await input(tabId, "Input.dispatchKeyEvent", { type: "keyUp", modifiers, key, code, windowsVirtualKeyCode: keyCode });
}

// Screenshots get an imageId so upload_image can reuse them (last 30 kept).
const images = new Map();
let imageSeq = 0;

// Off macOS a page in a minimized window may draw nothing by itself, and a picture then waits forever for the next frame.
// Asking again makes most browsers draw one. Opera on Windows also has to be told the page is active; when even that
// doesn't help, the window comes up for a moment without taking the focus.
async function shot(tabId, params, ms) {
  if (IS_MAC && !vivaldi) return cdp(tabId, "Page.captureScreenshot", params, ms);
  if (chrome.debugger.CANNOT) return cdp(tabId, "Page.captureScreenshot", params, ms);
  if (vivaldi) {
    // A picture asked for while another window came over this one never arrives, so ask again; inVivaldi wakes the window up first.
    for (const end = Date.now() + ms; ; ) {
      try {
        return await inVivaldi(tabId, () => cdp(tabId, "Page.captureScreenshot", params, Math.min(ms, 5000)));
      } catch (e) {
        if (!/timed out/.test(e.message) || Date.now() > end) throw e;
        await vivTurn(() => rouse(tabId, true));
      }
    }
  }
  const t0 = Date.now(), asked = [];
  let raised = null;
  try {
    for (let wait = 500, i = 0; ; wait = Math.min(2000, wait * 2), i++) {
      asked.push(cdp(tabId, "Page.captureScreenshot", params, Math.max(1000, t0 + ms - Date.now())));
      asked.at(-1).catch(() => {});
      const r = await Promise.race([...asked, new Promise((res) => setTimeout(res, wait))]);
      if (r) return r;
      if (Date.now() - t0 > ms) throw new Error("the page did not draw a picture in time; try again");
      if (i === 1) cdp(tabId, "Page.setWebLifecycleState", { state: "active" }, 3000).catch(() => {});
      if (i === 3) {
        const t = await chrome.tabs.get(tabId).catch(() => null);
        const w = t && (await chrome.windows.get(t.windowId).catch(() => null));
        if (w && w.state === "minimized") await chrome.windows.update((raised = w.id), { state: "normal", focused: false }).catch(() => {});
      }
    }
  } finally {
    if (raised) await keepMinimized(raised);
  }
}
async function grab(tabId) {
  const m = await cdp(tabId, "Page.getLayoutMetrics");
  const vp = m.cssVisualViewport || m.visualViewport;
  const cw = Math.round(vp.clientWidth);
  const ch = Math.round(vp.clientHeight);
  const { data } = await shot(tabId, { format: "png" }, 20000);
  const blob = await (await fetch("data:image/png;base64," + data)).blob();
  const bmp = await createImageBitmap(blob);
  return { bmp, cw, ch, k: bmp.width / cw };
}

// Full screenshot: the viewport scaled into the frame (its pixels are Claude's coordinates).
// zoom: region given in frame coordinates, returned at up to 1600 px wide. scale < 1 returns a smaller
// image (fewer tokens) but coordinates stay in the full frame.
async function capture(tabId, region, scale = 1) {
  const { bmp, cw, ch, k } = await grab(tabId); // k = device pixels per CSS pixel
  const fr = frameFor(cw, ch);
  const s = dbg.get(tabId);
  if (s) s.frame = fr;
  let src;
  let outW;
  let outH;
  if (region) {
    let [x0, y0, x1, y1] = region.map((v) => Number(v) * fr.fk);
    x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(cw, x1); y1 = Math.min(ch, y1);
    if (x1 <= x0 || y1 <= y0) throw new Error("zoom region is empty or outside the page");
    src = [x0 * k, y0 * k, (x1 - x0) * k, (y1 - y0) * k];
    outW = Math.min(1600, Math.round((x1 - x0) * k));
    outH = Math.round((outW * (y1 - y0)) / (x1 - x0));
  } else {
    src = [0, 0, bmp.width, bmp.height];
    outW = fr.W;
    outH = fr.H;
  }
  const enc = async (w, h) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(bmp, ...src, 0, 0, w, h);
    return b64(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.82 })).arrayBuffer());
  };
  const full = await enc(outW, outH);
  const imageId = "img_" + ++imageSeq;
  images.set(imageId, { data: full, mimeType: "image/jpeg" });
  if (images.size > 30) images.delete(images.keys().next().value);
  const sc = Math.max(0.1, Math.min(1, Number(scale) || 1));
  let data = full;
  let w = outW;
  let h = outH;
  if (sc < 1) {
    w = Math.max(1, Math.round(outW * sc));
    h = Math.max(1, Math.round(outH * sc));
    data = await enc(w, h);
  }
  const out = { image: { data, mimeType: "image/jpeg" }, imageId, width: w, height: h };
  if (!region) out.coordinateFrame = { width: fr.W, height: fr.H };
  if (sc < 1) out.note = `scaled image: coordinates stay in the ${fr.W}x${fr.H} frame`;
  return out;
}

// ---------------- the user signs in (passwords and codes are theirs) ----------------
// ask_user_to_sign_in: a system notification; clicking it brings that tab in front of them so Chrome can fill their
// saved password and they press Sign in. Pilot watches the tab, and once they are in it minimizes the window again
// and Claude carries on. Pilot itself never touches the password.
const signins = new Map(); // tabId -> { startUrl, hadSecret, notifiedAt, shownWin }
const userIsUsing = (winId) => [...signins.values()].some((r) => r.shownWin === winId);
const LOGINISH_HOST = /^(accounts?|log-?in|sign-?in|auth|sso|id|idp|identity|secure)\./i;
const LOGINISH_PATH = /\/(log[-_]?in|sign[-_]?in|auth|oauth2?|sso|session|sessions|challenge|verify|verification|2fa|mfa|otp|password)\//i;
function loginish(url) {
  try {
    const u = new URL(url);
    return LOGINISH_HOST.test(u.hostname) || LOGINISH_PATH.test(u.pathname.replace(/\/?$/, "/"));
  } catch (e) {
    return false;
  }
}
async function secretOnPage(tabId) {
  try {
    return (await pageAll(tabId, "secretVisible")).some((f) => f.secret);
  } catch (e) {
    if (String(e && e.message) === STOPPED) throw e;
    return null; // page busy (navigating): unknown
  }
}
if (chrome.notifications) chrome.notifications.onClicked.addListener(onNotice);
async function onNotice(id) {
  if (!id.startsWith("signin:")) return;
  const tabId = +id.slice(7);
  chrome.notifications.clear(id);
  const t = await chrome.tabs.get(tabId).catch(() => null);
  if (!t) return;
  const r = signins.get(tabId);
  if (r) r.shownWin = t.windowId;
  await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  await chrome.windows.update(t.windowId, { state: "normal", focused: true }).catch(() => {});
}
async function doneSigningIn(tabId, r, t) {
  signins.delete(tabId);
  if (chrome.notifications) chrome.notifications.clear(`signin:${tabId}`);
  const win = (t && t.windowId) || r.shownWin;
  if (win) await keepMinimized(win, true);
}

// ---------------- GIF recording ----------------
const recs = new Map(); // Claude session -> { on, frames }
const recOf = (session) => {
  const k = String(session || "default");
  if (!recs.has(k)) recs.set(k, { on: false, frames: [] });
  return recs.get(k);
};
const anyRecording = () => [...recs.values()].some((r) => r.on);
const GIF_W = 720;

// at / drag are in screenshot-frame coordinates (what Claude sees); they're mapped to the GIF size here.
async function captureFrame(tabId, label, at, drag, rec) {
  try {
    const { bmp, cw, ch } = await grab(tabId);
    const s = Math.min(1, GIF_W / cw);
    const W = Math.round(cw * s);
    const H = Math.round(ch * s);
    const c = new OffscreenCanvas(W, H);
    c.getContext("2d").drawImage(bmp, 0, 0, bmp.width, bmp.height, 0, 0, W, H);
    const blob = await c.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    const g = fkOf(tabId) * s; // frame px -> GIF px
    rec.frames.push({
      blob, W, H, label,
      at: at ? [at[0] * g, at[1] * g] : null,
      drag: drag ? [drag[0] * g, drag[1] * g, drag[2] * g, drag[3] * g] : null,
    });
    if (rec.frames.length > 150) rec.frames.shift();
  } catch (e) {}
}

// Adaptive palette for the whole recording: a coarse 4x4x4 cube (so rare colours stay close), the overlay
// colours, then the most used colours of the frames (sampled every `step` pixels; quality 1 = every pixel).
const OVERLAY_COLORS = [[255, 122, 0], [0, 0, 0], [255, 255, 255], [220, 38, 38], [217, 119, 87], [30, 30, 30]];
function buildPalette(rgbaFrames, step) {
  const pal = [];
  for (let r = 0; r < 4; r++) for (let g = 0; g < 4; g++) for (let b = 0; b < 4; b++) pal.push([r * 85, g * 85, b * 85]);
  pal.push(...OVERLAY_COLORS);
  const hist = new Uint32Array(32768);
  for (const d of rgbaFrames)
    for (let j = 0; j < d.length; j += 4 * step) hist[((d[j] >> 3) << 10) | ((d[j + 1] >> 3) << 5) | (d[j + 2] >> 3)]++;
  const bins = [];
  for (let i = 0; i < 32768; i++) if (hist[i]) bins.push(i);
  bins.sort((a, b) => hist[b] - hist[a]);
  for (const i of bins) {
    if (pal.length >= 256) break;
    pal.push([((i >> 10) << 3) + 4, (((i >> 5) & 31) << 3) + 4, ((i & 31) << 3) + 4]);
  }
  while (pal.length < 256) pal.push([0, 0, 0]);
  return pal;
}
function quantize(rgba, pal, lut) {
  const n = rgba.length / 4;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const key = ((rgba[j] >> 3) << 10) | ((rgba[j + 1] >> 3) << 5) | (rgba[j + 2] >> 3);
    let idx = lut[key];
    if (idx < 0) {
      const r = ((key >> 10) << 3) + 4, g = (((key >> 5) & 31) << 3) + 4, b = ((key & 31) << 3) + 4;
      let best = 1e9;
      for (let p = 0; p < 256; p++) {
        const dr = pal[p][0] - r, dg = pal[p][1] - g, db = pal[p][2] - b;
        const dd = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (dd < best) { best = dd; idx = p; }
      }
      lut[key] = idx;
    }
    out[i] = idx;
  }
  return out;
}

function lzw(indices, minCodeSize) {
  const out = [];
  let cur = 0;
  let nbits = 0;
  let size = minCodeSize + 1;
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  let next = eoi + 1;
  let table = new Map();
  const emit = (code) => {
    cur |= code << nbits;
    nbits += size;
    while (nbits >= 8) {
      out.push(cur & 255);
      cur >>= 8;
      nbits -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 256 + k;
    const hit = table.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      next = eoi + 1;
      size = minCodeSize + 1;
      table = new Map();
    } else {
      if (next >= 1 << size) size++;
      table.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (nbits > 0) out.push(cur & 255);
  return out;
}

function encodeGif(frames, W, H, delays, pal) {
  const b = [];
  const u16 = (v) => b.push(v & 255, (v >> 8) & 255);
  const str = (s) => { for (const ch of s) b.push(ch.charCodeAt(0)); };
  str("GIF89a");
  u16(W); u16(H);
  b.push(0xf7, 0, 0); // global colour table, 256 entries
  for (let i = 0; i < 256; i++) b.push(pal[i][0], pal[i][1], pal[i][2]);
  b.push(0x21, 0xff, 0x0b); str("NETSCAPE2.0"); b.push(3, 1, 0, 0, 0); // loop forever
  frames.forEach((idx, f) => {
    b.push(0x21, 0xf9, 0x04, 0x04); u16(delays[f]); b.push(0, 0); // graphic control: delay (1/100 s)
    b.push(0x2c); u16(0); u16(0); u16(W); u16(H); b.push(0);
    b.push(8);
    const data = lzw(idx, 8);
    for (let i = 0; i < data.length; i += 255) {
      const chunk = data.slice(i, i + 255);
      b.push(chunk.length, ...chunk);
    }
    b.push(0);
  });
  b.push(0x3b);
  return new Uint8Array(b);
}

async function exportGif(opt = {}, filename, rec) {
  if (BROWSER === "safari") throw new Error("GIF recordings are not available in Safari yet");
  if (!rec.frames.length) throw new Error("no frames recorded. Use start_recording, then act (every computer/navigate action adds a frame).");
  const { W, H } = rec.frames[0];
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext("2d", { willReadFrequently: true });
  const rgba = [];
  const n = rec.frames.length;
  for (let i = 0; i < n; i++) {
    const f = rec.frames[i];
    g.drawImage(await createImageBitmap(f.blob), 0, 0, W, H);
    if (opt.showDragPaths !== false && f.drag) {
      const [sx, sy, ex, ey] = f.drag;
      const ang = Math.atan2(ey - sy, ex - sx);
      g.strokeStyle = "rgb(220,38,38)";
      g.fillStyle = "rgb(220,38,38)";
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(sx, sy);
      g.lineTo(ex, ey);
      g.stroke();
      g.beginPath();
      g.moveTo(ex, ey);
      g.lineTo(ex - 14 * Math.cos(ang - 0.45), ey - 14 * Math.sin(ang - 0.45));
      g.lineTo(ex - 14 * Math.cos(ang + 0.45), ey - 14 * Math.sin(ang + 0.45));
      g.closePath();
      g.fill();
    }
    if (opt.showClickIndicators !== false && f.at) {
      g.beginPath();
      g.arc(f.at[0], f.at[1], 13, 0, Math.PI * 2);
      g.fillStyle = "rgba(255,122,0,0.35)";
      g.fill();
      g.lineWidth = 3;
      g.strokeStyle = "rgb(255,122,0)";
      g.stroke();
    }
    if (opt.showActionLabels !== false && f.label) {
      g.font = "bold 13px -apple-system, Helvetica, sans-serif";
      const t = f.label.slice(0, 80);
      const w = g.measureText(t).width + 16;
      g.fillStyle = "rgba(0,0,0,0.85)";
      g.fillRect(8, H - 34, w, 22);
      g.fillStyle = "#fff";
      g.fillText(t, 16, H - 18);
    }
    if (opt.showProgressBar !== false) {
      g.fillStyle = "rgb(255,122,0)";
      g.fillRect(0, H - 4, (W * (i + 1)) / n, 4);
    }
    if (opt.showWatermark !== false) {
      g.font = "bold 12px -apple-system, Helvetica, sans-serif";
      const t = "Pilot";
      const w = g.measureText(t).width + 14;
      g.fillStyle = "rgb(217,119,87)";
      g.fillRect(W - w - 8, H - 30, w, 20);
      g.fillStyle = "#fff";
      g.fillText(t, W - w - 1, H - 16);
    }
    rgba.push(g.getImageData(0, 0, W, H).data);
  }
  const step = Math.max(1, Math.min(30, Math.round(Number(opt.quality) || 10)));
  const pal = buildPalette(rgba, step);
  const lut = new Int16Array(32768).fill(-1);
  const frames = rgba.map((d) => quantize(d, pal, lut));
  const delays = frames.map((_, i) => (i === n - 1 ? 250 : 90));
  const gif = encodeGif(frames, W, H, delays, pal);
  const name = (filename || `recording-${new Date().toISOString().replace(/[:.]/g, "-")}.gif`).replace(/[^\w.\- ]/g, "_");
  return { __file: { name: name.endsWith(".gif") ? name : name + ".gif", data: b64(gif.buffer) }, frames: n, width: W, height: H };
}

function frameLabel(cmd, a, r) {
  if (a.action_summary) return String(a.action_summary);
  if (cmd === "navigate") return `navigate ${a.url}`;
  if (cmd === "tabs_create") return `open ${a.url}`;
  if (cmd === "computer") {
    if (a.action === "type") return `type "${String(a.text || "").slice(0, 40)}"`;
    if (a.action === "key") return `key ${a.text}`;
    if (a.action === "scroll") return `scroll ${a.scroll_direction || "down"}`;
    if (r && r.at) return `${a.action} (${r.at[0]}, ${r.at[1]})`;
    return a.action;
  }
  return cmd;
}

// ---------------- commands (same names as the official extension) ----------------
const parts = new Map(); // id -> base64 so far
const whole = (f) => { if (!f.part) return f; const data = parts.get(f.part); parts.delete(f.part); return { name: f.name, mimeType: f.mimeType, data: data || "" }; };
const commands = {
  // debug (socket only): run the clean-up now; force: as if Pilot had been idle for 30 minutes
  async _tidyUp({ force = false } = {}) {
    return tidyUp({ force, self: 1 }); // this call itself counts as in flight
  },
  // debug (socket only): what Pilot knows about a tab
  async _state({ tabId }) {
    const s = dbg.get(tabId);
    return s ? { attached: true, dialog: s.dialog } : { attached: false };
  },
  async whoami() {
    const { lastWake } = await chrome.storage.local.get("lastWake");
    return { email: await profileEmail(), browser: (await browserName()) || "chrome", version: VERSION, codeStamp: CODE_STAMP, stoppedByUser: paused, lastWake, idleMs: inflight > 1 ? 0 : Date.now() - lastActivity };
  },
  async reload() {
    setTimeout(() => chrome.runtime.reload(), 200);
    return { reloading: true };
  },
  // Test helper: can only STOP (same as the toolbar button). Resuming is only possible with the button,
  // so no script or Claude session can override the user's stop.
  async _pause() {
    paused = true;
    await chrome.storage.local.set({ paused });
    for (const tabId of [...dbg.keys()]) detach(tabId);
    badge();
    return { paused };
  },
  async _fit() {
    const win = await agentWindowId();
    if (!win) return { note: "no Claude window" };
    return fitWindow(win);
  },

  async tabs_context({ all = false } = {}) {
    const win = await agentWindowId();
    let tabs = all || win ? await chrome.tabs.query(all ? {} : { windowId: win }) : [];
    const mine = new Set();
    if (win) for (const t of await chrome.tabs.query({})) if (t.windowId !== win && (await openedByClaude(t, win))) mine.add(t.id);
    if (!all) tabs = tabs.concat((await chrome.tabs.query({})).filter((t) => mine.has(t.id)));
    const w = win ? await chrome.windows.get(win).catch(() => null) : null;
    return {
      claudeWindow: win,
      claudeWindowState: w ? `${w.state} ${w.width}x${w.height}` : undefined,
      tabs: tabs.map((t) => ({
        tabId: t.id, title: t.title, url: t.url, active: t.active, inClaudeWindow: t.windowId === win,
        popupFromClaude: mine.has(t.id) || undefined,
      })),
      note: win ? undefined : "Claude has no tabs yet. Use tabs_create.",
    };
  },
  async tabs_create({ url } = {}) {
    if (url) {
      url = withScheme(url);
      const bad = schemeError(url);
      if (bad) throw new Error(bad);
      const why = blockedReason(url);
      if (why) throw new Error(why);
    }
    const tabId = await newAgentTab();
    await attach(tabId).catch(() => {});
    if (url) {
      const t0 = Date.now();
      await chrome.tabs.update(tabId, { url });
      const r = await waitNav(tabId, t0, 1500, 30000);
      await guardUrl(tabId);
      return landed(tabId, t0, r);
    }
    return tabInfo(tabId);
  },
  async tabs_close({ tabId }) {
    const t = await agentTab(tabId);
    const win = await agentWindowId();
    // the last tab would close Claude's window: leave a blank tab so the window (and its size) stays.
    // A sign-in popup's window just closes with its tab.
    // Tabs closing at the same moment don't count as left: two parallel closes used to take the window with them,
    // and a profile with no window shuts down in the middle of the call.
    closing.add(tabId);
    try {
      if (t.windowId === win)
        await serialWin(async () => {
          const left = (await chrome.tabs.query({ windowId: t.windowId })).filter((x) => !closing.has(x.id));
          if (!left.length) {
            const blank = await chrome.tabs.create({ windowId: t.windowId, url: "about:blank", active: vivaldi === true });
            await drawn(blank.id);
          }
        });
      claimed.delete(tabId);
      await vivTurn(() => chrome.tabs.remove(tabId));
    } finally {
      closing.delete(tabId);
    }
    if (t.windowId === win) await keepMinimized(t.windowId);
    return { closed: tabId };
  },
  async tabs_adopt({ tabId }) {
    if (BROWSER === "safari") throw new Error("in Safari Claude only works in windows it opened itself: open the page's address with navigate");
    const t0 = await chrome.tabs.get(tabId);
    const why = blockedReason(t0.url);
    if (why) throw new Error(why);
    let win = await agentWindowId();
    if (!win) {
      const t = await newAgentTab();
      win = await agentWindowId();
      await chrome.tabs.move(tabId, { windowId: win, index: -1 });
      await chrome.tabs.remove(t);
    } else {
      await chrome.tabs.move(tabId, { windowId: win, index: -1 });
    }
    await chrome.tabs.update(tabId, { active: true });
    await markOurs(tabId); // Claude's for now; the adopted list says that it goes back
    const { adopted = [] } = await chrome.storage.local.get("adopted");
    await chrome.storage.local.set({ adopted: [...adopted.filter((id) => id !== tabId).slice(-50), tabId] });
    return tabInfo(tabId);
  },

  async navigate({ tabId, url, force = false }) {
    const s = await ready(tabId, false, true);
    const hist = url === "back" || url === "forward";
    if (!hist) {
      url = withScheme(url);
      const bad = schemeError(url);
      if (bad) throw new Error(bad);
      const why = blockedReason(url);
      if (why) throw new Error(why);
    }
    if (isSlow(s.url) || (!hist && isSlow(url))) await pace(tabId, !hist && isSlow(url) ? url : s.url);
    // Firefox only asks "Leave site?" after a real click, Opera on Windows leaves without asking, and Vivaldi crashes when a
    // tab that asked is closed later: ask the page itself.
    const askPage = vivaldi || (BROWSER === "opera" && !IS_MAC);
    if (askPage && force) await mayLose(tabId);
    if (!force && (chrome.debugger.unsaved ? await chrome.debugger.unsaved(tabId) : askPage && (await unsaved(tabId))))
      throw new Error('The page asked "Leave site? Changes you made may not be saved." so Claude stayed on it. Call navigate again with force: true only if the unsaved input is yours or the user agreed to lose it.');
    const t0 = Date.now();
    if (url === "back") await chrome.tabs.goBack(tabId);
    else if (url === "forward") await chrome.tabs.goForward(tabId);
    else await chrome.tabs.update(tabId, { url });
    const r = await waitNav(tabId, t0, hist ? 400 : 1500, 30000);
    if (r === "dialog") {
      // "Leave site? Changes you made may not be saved."
      const st = dbg.get(tabId);
      await cdp(tabId, "Page.handleJavaScriptDialog", { accept: !!force }).catch(() => {});
      if (st) st.dialog = null;
      if (!force)
        throw new Error('The page asked "Leave site? Changes you made may not be saved." so Claude stayed on it. Call navigate again with force: true only if the unsaved input is yours or the user agreed to lose it.');
      await waitNav(tabId, t0, 1500, 30000);
    }
    await guardUrl(tabId);
    return landed(tabId, t0, r);
  },

  async computer(a) {
    if (!a._prof) return commands._computer(a);
    prof = [];
    const t = (profT = Date.now());
    try {
      const r = await commands._computer(a);
      return { ...r, _prof: [...prof, `total ${Date.now() - t}`] };
    } finally {
      prof = null;
    }
  },
  async _computer(a) {
    const tabId = a.tabId;
    const s = await ready(tabId);
    mark("ready");
    const act = a.action;
    const mods = modBits(a.modifiers);
    if (isSlow(s.url) && !["screenshot", "zoom", "wait", "scroll_to"].includes(act)) await pace(tabId, s.url);
    const at = (xy) => toFrame(tabId, xy); // CSS -> screenshot frame, for results
    switch (act) {
      case "screenshot":
        return capture(tabId, null, a.scale);
      case "zoom":
        if (!Array.isArray(a.region) || a.region.length !== 4) throw new Error("zoom needs region [x0, y0, x1, y1]");
        return capture(tabId, a.region.map(Number), a.scale);
      case "left_click":
      case "right_click":
      case "double_click":
      case "triple_click": {
        const [x, y] = await point(tabId, a);
        const button = act === "right_click" ? "right" : "left";
        const count = act === "double_click" ? 2 : act === "triple_click" ? 3 : 1;
        await bankFrame(tabId, [x, y]);
        // A link that opens a new tab would bring Chrome to the front: Pilot opens that tab itself, in the background.
        const { frameId: inFrame, local: localRef } = a.ref ? parseRef(a.ref) : { frameId: 0 };
        const newTab = act === "left_click" && !mods && (await page(tabId, "opensTab", a.ref ? { ref: localRef } : { x, y }, inFrame).catch(() => ({}))).yes;
        await clickAt(tabId, x, y, button, count, mods);
        let openedTab;
        if (newTab) {
          await input(tabId, "Runtime.evaluate", { expression: "0" }).catch(() => {}); // the click has been handled
          const { url } = await page(tabId, "openedTab", {}, inFrame).catch(() => ({}));
          if (url) {
            const why = blockedReason(url);
            if (why) throw new Error(why);
            const { windowId } = await chrome.tabs.get(tabId);
            openedTab = (await chrome.tabs.create({ windowId, url, active: false, openerTabId: tabId })).id;
            await markOurs(openedTab);
            await keepMinimized(windowId);
          }
        }
        if (a.ref && button === "left") {
          const { frameId, local } = parseRef(a.ref);
          await page(tabId, "focusRef", { ref: local }, frameId).catch(() => {});
        }
        await settle(tabId);
        return { done: act, at: at([x, y]), ...(await tabInfo(tabId)), ...(openedTab ? { openedTab } : {}) };
      }
      case "hover": {
        const [x, y] = await point(tabId, a);
        await moveTo(tabId, x, y, { modifiers: mods });
        await cdp(tabId, "Runtime.evaluate", { expression: "0" }).catch(() => {});
        return { done: "hover", at: at([x, y]) };
      }
      case "type": {
        const text = String(a.text ?? "");
        await bankFrame(tabId);
        await noSecretFocus(tabId);
        const parts = text.split("\n");
        for (let i = 0; i < parts.length; i++) {
          if (parts[i]) await input(tabId, "Input.insertText", { text: parts[i] }, 20000 + parts[i].length); // very long Arabic text can take half a minute on a slow Mac, two on a slow Windows laptop
          if (i < parts.length - 1) await pressCombo(tabId, "Enter");
        }
        await settle(tabId);
        return { done: "type", chars: text.length };
      }
      case "key": {
        const times = Math.min(100, Math.max(1, a.repeat || 1));
        const combos = String(a.text || "").split(/\s+/).filter(Boolean);
        if (!combos.length) throw new Error("key needs text, e.g. \"Enter\" or \"cmd+a\"");
        // Letters one by one, or a paste, are typing too.
        const types = (c) => /^(shift\+)?(.|space)$/iu.test(c) || /^(.*\+)?(cmd|command|meta|ctrl|control)\+(.*\+)?v$/i.test(c);
        await bankFrame(tabId);
        for (let n = 0; n < times; n++)
          for (const c of combos) {
            if (types(c)) await noSecretFocus(tabId); // again each time: Tab may have moved into a password field
            await pressCombo(tabId, c);
          }
        await settle(tabId);
        return { done: "key", keys: combos, repeat: times };
      }
      case "scroll": {
        const fr = (dbg.get(tabId) || {}).frame || { cw: 1280, ch: 860 };
        const [x, y] = a.coordinate || a.ref ? await point(tabId, a) : [fr.cw / 2, fr.ch / 2];
        const n = Math.min(10, Math.max(1, a.scroll_amount || 3)) * 100;
        const dir = a.scroll_direction || "down";
        const dx = dir === "left" ? -n : dir === "right" ? n : 0;
        const dy = dir === "up" ? -n : dir === "down" ? n : 0;
        await moveTo(tabId, x, y);
        await mouse(tabId, "mouseWheel", x, y, { deltaX: dx, deltaY: dy, modifiers: mods });
        // No fixed wait: Claude's next call comes later anyway. Only for a GIF frame, let a smooth scroll finish
        // (waits in the page for scrollend, max 400 ms).
        if (anyRecording())
          await cdp(tabId, "Runtime.evaluate", {
            expression: "new Promise((r) => { const t = setTimeout(r, 400); addEventListener('scrollend', () => { clearTimeout(t); r(); }, { once: true, capture: true }); })",
            awaitPromise: true,
          }).catch(() => {});
        else await cdp(tabId, "Runtime.evaluate", { expression: "0" }).catch(() => {});
        return { done: "scroll", direction: dir, pixels: n };
      }
      case "scroll_to": {
        if (!a.ref) throw new Error("scroll_to needs ref");
        return { done: "scroll_to", center: at(await refPoint(tabId, a.ref)) };
      }
      case "left_click_drag": {
        if (!Array.isArray(a.start_coordinate)) throw new Error("left_click_drag needs start_coordinate and coordinate");
        const [sx, sy] = toCss(tabId, a.start_coordinate);
        const [ex, ey] = await point(tabId, a);
        await bankFrame(tabId, [sx, sy]);
        if ((dbg.get(tabId) || {}).touch) {
          await touch(tabId, "touchStart", [[sx, sy]]);
          for (let i = 1; i <= 12; i++) await touch(tabId, "touchMove", [[sx + ((ex - sx) * i) / 12, sy + ((ey - sy) * i) / 12]]);
          await touch(tabId, "touchEnd", []);
          await settle(tabId);
          return { done: "drag", from: at([sx, sy]), to: at([ex, ey]) };
        }
        await moveTo(tabId, sx, sy);
        await mouse(tabId, "mousePressed", sx, sy, { button: "left", buttons: 1, clickCount: 1 });
        for (let i = 1; i <= 12; i++)
          await mouse(tabId, "mouseMoved", sx + ((ex - sx) * i) / 12, sy + ((ey - sy) * i) / 12, { button: "left", buttons: 1 });
        await mouse(tabId, "mouseReleased", ex, ey, { button: "left", buttons: 0, clickCount: 1 });
        await tuck(tabId);
        (dbg.get(tabId) || {}).mouse = { x: ex, y: ey };
        await settle(tabId);
        return { done: "drag", from: at([sx, sy]), to: at([ex, ey]) };
      }
      case "wait": {
        const s = Math.min(30, Math.max(0, Number(a.duration) || 1));
        await idle(s * 1000);
        return { done: "wait", seconds: s };
      }
      default:
        throw new Error(`unknown action "${act}"`);
    }
  },

  async read_page({ tabId, filter = "all", depth, ref_id, max_chars }) {
    await ready(tabId);
    if (ref_id) {
      const { frameId, local } = parseRef(ref_id);
      const r = await page(tabId, "tree", { filter, depth, refId: local, maxChars: max_chars }, frameId);
      return { text: frameRefs(r.lines.join("\n"), frameId) + (r.truncated ? "\n... (truncated)" : "") };
    }
    const all = await pageAll(tabId, "tree", { filter, depth, maxChars: max_chars });
    const main = all.find((f) => f.frameId === 0);
    if (!main) throw new Error("could not read this page (chrome:// pages, the Web Store and PDFs can't be read)");
    let out = `URL: ${main.url}\nTitle: ${main.title}\nViewport: ${main.viewport.width}x${main.viewport.height}, scrollY ${main.viewport.scrollY} of ${main.viewport.pageHeight}\n\n${main.lines.join("\n")}`;
    for (const f of all) {
      if (f.frameId === 0 || !f.lines.length) continue;
      out += `\n\n--- frame ${f.frameId}: ${f.url.slice(0, 120)} ---\n` + frameRefs(f.lines.join("\n"), f.frameId);
    }
    if (all.some((f) => f.truncated)) out += "\n... (truncated: use ref_id or depth to focus)";
    return { text: out };
  },
  async find({ tabId, query }) {
    await ready(tabId);
    const all = await pageAll(tabId, "find", { query });
    // Best matches first across all frames (fields/buttons before text, big containers last).
    const lines = all
      .flatMap((f) => f.lines.map((l, i) => ({ l: frameRefs(l, f.frameId) + (f.frameId ? ` (in frame ${f.frameId})` : ""), score: ((f.scores || [])[i] || 0) - (f.frameId ? 8 : 0), f: f.frameId, i })))
      .sort((a, b) => b.score - a.score || a.f - b.f || a.i - b.i)
      .slice(0, 20)
      .map((x) => x.l);
    return { text: lines.length ? lines.join("\n") : `nothing matches "${query}"` };
  },
  async get_page_text({ tabId, max_chars }) {
    await ready(tabId);
    const r = await page(tabId, "text", { maxChars: max_chars });
    return { text: `URL: ${r.url}\nTitle: ${r.title}\n\n${r.text}${r.truncated ? "\n... (truncated)" : ""}` };
  },
  async form_input({ tabId, ref, value }) {
    const s = await ready(tabId);
    const { frameId, local } = parseRef(ref);
    const fieldUrl = frameId ? ((await chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => null)) || {}).url : s.url;
    if (!isLocalDev(fieldUrl) && (await page(tabId, "fieldInfo", { ref: local }, frameId).catch(() => ({}))).secret)
      throw new Error(SECRET_FIELD);
    if (isSlow(s.url)) await pace(tabId, s.url);
    return page(tabId, "form", { ref: local, value }, frameId);
  },
  async javascript_tool({ tabId, text, ref }) {
    await ready(tabId);
    let expression = String(text);
    let token = null;
    if (ref) {
      // Playwright-style: text is a function that gets the element, e.g. (el) => el.getBoundingClientRect()
      const { frameId, local } = parseRef(ref);
      if (frameId !== 0) throw new Error("javascript_tool with ref works for refs in the main page only");
      token = "j" + Math.random().toString(36).slice(2);
      await page(tabId, "mark", { ref: local, token, attr: MARK_ATTR });
      expression = `(async () => { const el = document.querySelector('[${MARK_ATTR}="${token}"]'); try { return await (${text})(el); } finally { el && el.removeAttribute('${MARK_ATTR}'); } })()`;
    }
    let r = await cdp(tabId, "Runtime.evaluate", { expression, awaitPromise: true, userGesture: true, replMode: !ref, timeout: 25000 }, 30000);
    // REPL mode leaves a promise as it is when the code ends with one (fetch(...).then(...)): wait for its value.
    const id = !r.exceptionDetails && r.result.objectId;
    if (id && r.result.subtype === "promise") r = await cdp(tabId, "Runtime.awaitPromise", { promiseObjectId: id, returnByValue: true }, 30000);
    else if (id && r.result.subtype !== "node" && r.result.type !== "function")
      r = await cdp(tabId, "Runtime.callFunctionOn", { objectId: id, functionDeclaration: "function () { return this; }", returnByValue: true }).catch(() => r);
    if (id) cdp(tabId, "Runtime.releaseObject", { objectId: id }).catch(() => {});
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
    const v = r.result.value !== undefined ? r.result.value : r.result.description || r.result.type;
    let s = typeof v === "string" ? v : JSON.stringify(v, null, 2);
    if (s === undefined) return { text: "undefined" };
    // What sits in a password, code or card field (typed by the user, or filled in by Chrome) stays out of the answer.
    for (const f of await pageAll(tabId, "secretValues").catch(() => []))
      if (!isLocalDev(f.url || "")) for (const x of f.values) for (const y of [x, JSON.stringify(x).slice(1, -1)]) s = s.split(y).join("[BLOCKED]");
    return { text: s.slice(0, 50000) };
  },
  async read_console_messages({ tabId, onlyErrors = false, pattern, limit = 50, clear = false }) {
    const s = await ready(tabId, true);
    if (!s.runtime) {
      // Turned on only now (see attach): Chrome replays the messages the page logged before.
      s.runtime = true;
      await cdp(tabId, "Runtime.enable").catch(() => {});
      await cdp(tabId, "Runtime.evaluate", { expression: "0" }).catch(() => {});
    }
    let list = s.console;
    if (onlyErrors) list = list.filter((m) => m.level === "error");
    if (pattern) list = list.filter((m) => String(m.text).includes(pattern));
    const out = list.slice(-Math.min(200, limit)).map((m) => `[${m.level}] ${m.text}`);
    if (clear) s.console = [];
    return { text: out.length ? out.join("\n") : "no console messages since Claude attached to this tab" };
  },
  async read_network_requests({ tabId, urlPattern, regex, limit = 50, requestId, part, skipStatic = false }) {
    const s = await ready(tabId, true);
    if (requestId) {
      const e = s.net.get(requestId) || {};
      const resBody = async () => {
        const b = await cdp(tabId, "Network.getResponseBody", { requestId });
        return (b.base64Encoded ? "(binary, base64) " + b.body.slice(0, 2000) : b.body).slice(0, 50000);
      };
      const reqBody = async () => {
        if (e.postData) return e.postData;
        if (!e.hasPostData) return "(no request body)";
        const r = await cdp(tabId, "Network.getRequestPostData", { requestId }).catch(() => null);
        return r ? String(r.postData).slice(0, 20000) : "(request body not available)";
      };
      const hdrs = (h) => JSON.stringify(h || {}, null, 1);
      if (part === "request-headers") return { text: hdrs(e.reqHeaders) };
      if (part === "request-body") return { text: await reqBody() };
      if (part === "response-headers") return { text: hdrs(e.resHeaders) };
      if (part === "response-body" || !e.url) return { text: await resBody() };
      const body = await resBody().catch((x) => `(no response body: ${x.message || x})`);
      return { text: `${e.method} ${e.url}\nstatus: ${e.status || e.failed || "pending"}  type: ${e.type || ""}  mime: ${e.mimeType || ""}\n\n--- request headers\n${hdrs(e.reqHeaders)}\n\n--- request body\n${await reqBody()}\n\n--- response headers\n${hdrs(e.resHeaders)}\n\n--- response body\n${body}` };
    }
    let list = s.netOrder.map((id) => s.net.get(id)).filter(Boolean);
    if (urlPattern) list = list.filter((e) => e.url.includes(urlPattern));
    if (regex) {
      const re = new RegExp(regex, "i");
      list = list.filter((e) => re.test(e.url));
    }
    if (skipStatic) list = list.filter((e) => !(["Image", "Font", "Stylesheet", "Script", "Media"].includes(e.type) && e.status && e.status < 400));
    const out = list.slice(-Math.min(200, limit)).map((e) => `${e.requestId} ${e.method} ${e.status || (e.failed ? "FAILED " + e.failed : "...")} ${e.type || ""} ${e.url.slice(0, 200)}`);
    return { text: out.length ? out.join("\n") : "no requests since Claude attached to this tab" };
  },
  // A big file arrives in parts (one message can hold 1 MB): file_upload and drop then name it by its id.
  async _part({ id, data }) {
    if (!parts.has(id)) setTimeout(() => parts.delete(id), 5 * 60000);
    parts.set(id, (parts.get(id) || "") + data);
    return { ok: true };
  },
  async file_upload({ tabId, ref, paths, files }) {
    await ready(tabId);
    files = files && files.map(whole);
    if (!Array.isArray(paths) || !paths.length) throw new Error("paths must be a list of absolute file paths on this computer");
    const { frameId, local } = parseRef(ref);
    if (frameId !== 0 || (files && chrome.debugger.CANNOT)) {
      // Inside an iframe, and in Firefox: the MCP server sent the file bytes.
      if (!files) throw new Error("the files did not arrive; try again");
      const r = await page(tabId, "setFiles", { ref: local, files }, frameId);
      await settle(tabId);
      return { uploaded: r.files };
    }
    ref = local;
    const token = "u" + Math.random().toString(36).slice(2);
    await page(tabId, "mark", { ref, token, attr: MARK_ATTR });
    try {
      const doc = await cdp(tabId, "DOM.getDocument", { depth: 0 });
      const q = await cdp(tabId, "DOM.querySelector", { nodeId: doc.root.nodeId, selector: `[${MARK_ATTR}="${token}"]` });
      if (!q.nodeId) throw new Error("file input not reachable (inside a shadow root or iframe?)");
      await cdp(tabId, "DOM.setFileInputFiles", { nodeId: q.nodeId, files: paths });
    } finally {
      await page(tabId, "unmark", { token, attr: MARK_ATTR }).catch(() => {});
    }
    await settle(tabId);
    return { uploaded: paths };
  },
  async upload_image({ tabId, imageId, file, ref, coordinate, filename }) {
    await ready(tabId);
    let img;
    if (imageId) {
      img = images.get(imageId);
      if (!img) throw new Error(`${imageId} expired or unknown. Take a new screenshot and use its imageId.`);
      img = { name: filename || imageId + ".jpg", mimeType: img.mimeType, data: img.data };
    } else if (file) {
      img = { ...file, name: filename || file.name };
    } else throw new Error("give imageId (from a screenshot) or path (a local file)");
    if (ref) {
      const { frameId, local } = parseRef(ref);
      const r = await page(tabId, "setFiles", { ref: local, files: [img] }, frameId);
      await settle(tabId);
      return { uploaded: r.files, into: ref };
    }
    if (Array.isArray(coordinate) && coordinate.length === 2) {
      const [x, y] = toCss(tabId, coordinate);
      const r = await page(tabId, "drop", { x, y, files: [img] }, 0, chrome.debugger.CANNOT ? "MAIN" : undefined);
      await settle(tabId);
      return { dropped: img.name, onto: r.target, at: coordinate };
    }
    throw new Error("give ref (a file input) or coordinate (a drop target)");
  },
  async gif_creator({ action, filename, options, session }) {
    const rec = recOf(session);
    if (action === "start_recording") {
      if (!rec.on) rec.frames = []; // a new recording starts empty
      rec.on = true;
      return { recording: true, frames: rec.frames.length };
    }
    if (action === "stop_recording") {
      rec.on = false;
      return { recording: false, frames: rec.frames.length };
    }
    if (action === "clear") {
      rec.frames = [];
      return { cleared: true };
    }
    if (action === "export") return exportGif(options || {}, filename, rec);
    throw new Error("action must be start_recording, stop_recording, export or clear");
  },
  async ask_user_to_sign_in({ tabId, why }) {
    const t = await agentTab(tabId);
    const host = hostOf(t.url) || t.url;
    let r = signins.get(tabId);
    if (!r) signins.set(tabId, (r = { startUrl: t.url, hadSecret: false, notifiedAt: 0, shownWin: null }));
    r.hadSecret = r.hadSecret || (await secretOnPage(tabId)) === true;
    if (!chrome.notifications) throw new Error("Pilot has no notifications permission in this profile yet: reload the extension, or tell the user in chat which tab needs them");
    if (Date.now() - r.notifiedAt > 10 * 60000) {
      r.notifiedAt = Date.now();
      await chrome.notifications.create(`signin:${tabId}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/128.png"),
        title: "Claude needs you to sign in",
        message: `${host}: click here to open the page, then sign in.${why ? "\n" + String(why).slice(0, 120) : ""}`,
        contextMessage: `Pilot · ${(await profileEmail()) || ""}`,
        requireInteraction: true,
        priority: 2,
      });
    }
    // Done when no password/code field is showing (twice in a row), the page is no longer a sign-in page,
    // and something changed (another URL, or the password field that was there is gone).
    const end = Date.now() + 170000;
    let clear = 0;
    while (Date.now() < end) {
      if (paused) throw new Error(STOPPED);
      await idle(1500);
      const now = await chrome.tabs.get(tabId).catch(() => null);
      if (!now) {
        await doneSigningIn(tabId, r, null);
        return { signedIn: true, note: "the sign-in window closed by itself, which it does once the sign-in worked. Check the page Claude was working on." };
      }
      const url = now.url || "";
      const secret = await secretOnPage(tabId);
      clear = secret === false && !loginish(url) && (url !== r.startUrl || r.hadSecret) ? clear + 1 : 0;
      if (clear >= 2) {
        await doneSigningIn(tabId, r, now);
        return { signedIn: true, url, title: now.title };
      }
    }
    return {
      waiting: true,
      text: `the user has not finished signing in to ${host} yet. Call ask_user_to_sign_in again to keep waiting (it won't notify them twice within 10 minutes), and tell them in chat which site is waiting.`,
    };
  },
  async handle_dialog({ tabId, accept = true, promptText }) {
    await agentTab(tabId);
    const s = await attach(tabId);
    if (BROWSER === "safari") {
      // Safari can't keep a page waiting: the answer is stored for the next confirm() or prompt().
      await cdp(tabId, "Page.handleJavaScriptDialog", { accept: !!accept, promptText });
      return { text: `the next confirm or prompt on this page gets ${accept ? "OK" : "Cancel"}. Safari can't hold a dialog open, so an earlier one was answered with Cancel already: do the step that opened it again.` };
    }
    // Vivaldi now and then closes a dialog by itself, and a person can too: say so, or Claude thinks its answer counted.
    const lost = (d) => {
      s.lostDialog = null;
      return new Error(`The ${d.type} dialog was closed before this answer arrived, by the browser or the user. The page got ${d.ok ? "OK" : "Cancel"}. If that is not the answer you wanted, do the step that opened it again.`);
    };
    if (!s.dialog) {
      if (s.lostDialog && Date.now() - s.lostDialog.at < 60000) throw lost(s.lostDialog);
      return { text: "no dialog is open" };
    }
    const d = s.dialog;
    s.answering = true;
    try {
      await cdp(tabId, "Page.handleJavaScriptDialog", { accept: !!accept, promptText });
    } catch (e) {
      if (/No dialog is showing/.test(e.message)) throw lost(s.lostDialog || d);
      throw e;
    } finally {
      s.answering = false;
      s.dialog = null;
    }
    return { handled: d, accepted: !!accept };
  },
  // Emulated viewport for responsive checks. reset: back to the real window size (the natural default).
  // ---- Playwright-style tools ----
  // Wait for text to show up or go away, for a network response, or for some time.
  async wait_for({ tabId, text, textGone, url, time, timeout = 30 }) {
    const s = await ready(tabId, true);
    if (text == null && textGone == null && url == null) {
      if (time == null) throw new Error("give text, textGone, url or time");
      const ms = Math.min(120, Math.max(0, Number(time))) * 1000;
      await idle(ms);
      return { waited: ms / 1000 };
    }
    const limit = Math.min(180, Math.max(1, Number(timeout) || 30)) * 1000;
    const t0 = Date.now();
    const pageText = async () => {
      const r = await cdp(tabId, "Runtime.evaluate", { expression: "(document.body ? document.body.innerText : '') + '\\n' + [...document.querySelectorAll('input, textarea')].map((e) => e.value).join('\\n')", returnByValue: true }).catch(() => null);
      return String((r && r.result && r.result.value) || "");
    };
    while (Date.now() - t0 < limit) {
      if (paused) throw new Error(STOPPED);
      if (!(await tabStatus(tabId))) throw new Error(`tab ${tabId} was closed while waiting`);
      if (s.dialog) return { dialog: s.dialog, note: "a dialog opened while waiting; call handle_dialog" };
      let ok = true;
      if (text != null || textGone != null) {
        const t = await pageText();
        if (text != null && !t.toLowerCase().includes(String(text).toLowerCase())) ok = false;
        if (textGone != null && t.toLowerCase().includes(String(textGone).toLowerCase())) ok = false;
      }
      let hit = null;
      if (ok && url != null) {
        const want = String(url);
        for (let i = s.netOrder.length - 1; i >= 0; i--) {
          const e = s.net.get(s.netOrder[i]);
          if (!e || (e.doneAt || 0) < t0) continue;
          if (e.url.includes(want) && (e.status || e.failed)) { hit = e; break; }
        }
        if (!hit) ok = false;
      }
      if (ok) return { found: true, after: Math.round((Date.now() - t0) / 100) / 10, ...(hit ? { response: { requestId: hit.requestId, status: hit.status || "FAILED " + hit.failed, url: hit.url.slice(0, 300) } } : {}) };
      await sleep(250);
    }
    const what = [text != null && `text "${text}" to appear`, textGone != null && `text "${textGone}" to go away`, url != null && `a response from "${url}"`].filter(Boolean).join(" and ");
    throw new Error(`wait_for timed out after ${limit / 1000}s waiting for ${what}`);
  },
  // CSS media, network, location, time zone, language, user agent and URL blocking, for one tab (kept across re-attach).
  async emulate({ tabId, reset = false, ...want }) {
    await ready(tabId);
    const no = Object.keys(want).filter((k) => want[k] != null && CANNOT.emulate.includes(k));
    if (no.length) throw new Error(`${CANNOT.name} can't change ${no.join(", ")} from an extension. Use Pilot in a Chromium browser (Chrome, Edge, Brave...) for that.`);
    const { emus = {} } = await chrome.storage.local.get("emus");
    const prev = emus[tabId] || {};
    const e = reset ? {} : { ...prev };
    for (const k of EMU_KEYS) {
      if (want[k] === null) delete e[k];
      else if (want[k] !== undefined) e[k] = want[k];
    }
    if (e.geolocation && (typeof e.geolocation.latitude !== "number" || typeof e.geolocation.longitude !== "number")) throw new Error("geolocation needs {latitude, longitude}");
    if (Object.keys(e).length) emus[tabId] = e;
    else delete emus[tabId];
    await chrome.storage.local.set({ emus });
    const refused = await applyEmu(tabId, e, prev);
    const out = { tabId, emulating: Object.keys(e).length ? e : "nothing (real settings)" };
    // Never say it worked when it didn't. (Newer Chrome versions keep the time zone and number formats to themselves.)
    if (refused.length) {
      if (refused.some((r) => r.startsWith("timezone"))) {
        delete e.timezone;
        emus[tabId] = e;
        if (!Object.keys(e).length) delete emus[tabId], (out.emulating = "nothing (real settings)");
        await chrome.storage.local.set({ emus });
      }
      out.notApplied = refused.map((r) => r + (r.startsWith("locale") ? " (the site does get this language; only the browser's own date and number formats stay)" : " (the page still sees the real time zone)"));
    }
    return out;
  },
  // Screenshot to a file: the visible part, the whole scrollable page, or one element. Also returns a small preview.
  async page_screenshot({ tabId, fullPage = false, ref, format = "png", scale = "css", name }) {
    await ready(tabId);
    const fmt = ["png", "jpeg", "webp"].includes(format) ? format : "png";
    const dprR = await cdp(tabId, "Runtime.evaluate", { expression: "devicePixelRatio", returnByValue: true }).catch(() => null);
    const dpr = Number(dprR && dprR.result && dprR.result.value) || 1;
    const k = scale === "device" ? 1 : 1 / dpr;
    let clip = null;
    let note;
    if (ref) {
      const { frameId, local } = parseRef(ref);
      if (frameId !== 0) throw new Error("element screenshots work for refs in the main page (not inside an iframe); use fullPage or the iframe's own ref");
      const r = await page(tabId, "rect", { ref: local });
      const m = await cdp(tabId, "Page.getLayoutMetrics");
      const vp = m.cssVisualViewport || m.visualViewport;
      clip = { x: vp.pageX + r.x - r.width / 2, y: vp.pageY + r.y - r.height / 2, width: Math.max(1, r.width), height: Math.max(1, r.height), scale: k };
    } else if (fullPage) {
      const m = await cdp(tabId, "Page.getLayoutMetrics");
      const cs = m.cssContentSize || m.contentSize;
      const maxH = Math.floor(16000 / (scale === "device" ? dpr : 1));
      if (cs.height > maxH) note = `page is ${Math.round(cs.height)}px tall: captured the top ${maxH}px`;
      clip = { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.min(Math.ceil(cs.height), maxH), scale: k };
    }
    const params = { format: fmt, ...(fmt !== "png" ? { quality: 88 } : {}), ...(clip ? { clip, captureBeyondViewport: !!fullPage } : {}) };
    if (!clip && k !== 1) {
      const m = await cdp(tabId, "Page.getLayoutMetrics");
      const vp = m.cssVisualViewport || m.visualViewport;
      params.clip = { x: vp.pageX, y: vp.pageY, width: vp.clientWidth, height: vp.clientHeight, scale: k };
    }
    const pic = await shot(tabId, params, 60000);
    const blob = await (await fetch(`data:image/${fmt};base64,` + pic.data)).blob();
    const bmp = await createImageBitmap(blob);
    // preview for Claude: long edge at most 1568 px (what the model sees anyway)
    const pk = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * pk)), Math.max(1, Math.round(bmp.height * pk)));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const pv = await c.convertToBlob({ type: "image/jpeg", quality: 0.8 });
    const pvData = await blobToB64(pv);
    const t = await chrome.tabs.get(tabId).catch(() => ({}));
    const file = (name ? String(name).replace(/[\/\\]/g, "_") : `page-${slug(t.title || "screenshot")}-${Date.now()}`).replace(/\.(png|jpe?g|webp)$/i, "") + "." + (fmt === "jpeg" ? "jpg" : fmt);
    return { image: { data: pvData, mimeType: "image/jpeg" }, __file: { name: file, data: pic.data }, width: bmp.width, height: bmp.height, ...(note ? { note } : {}) };
  },
  // Save the page as a PDF (falls back to an image PDF of the full page when Chrome can't print here).
  async save_pdf({ tabId, landscape = false, printBackground = true, name }) {
    await ready(tabId);
    const t = await chrome.tabs.get(tabId).catch(() => ({}));
    const file = (name ? String(name).replace(/[\/\\]/g, "_").replace(/\.pdf$/i, "") : slug(t.title || "page")) + ".pdf";
    try {
      const r = await cdp(tabId, "Page.printToPDF", { landscape, printBackground, preferCSSPageSize: true }, 90000);
      return { __file: { name: file, data: r.data }, kind: "printed (text stays selectable)" };
    } catch (e) {
      const s = await commands.page_screenshot({ tabId, fullPage: true, format: "jpeg", scale: "css" });
      return { __pdfFromJpeg: { name: file, data: s.__file.data, width: s.width, height: s.height }, kind: "image of the full page (this browser has no way to print to a file here)" };
    }
  },
  // Drop files (real paths, any size) or data (mime -> text) onto an element, as if dragged in from outside.
  async drop({ tabId, ref, coordinate, paths, data, files }) {
    await ready(tabId);
    if (!(Array.isArray(paths) && paths.length) && !(data && typeof data === "object" && Object.keys(data).length)) throw new Error("give paths (files) or data ({mime: text})");
    const [x, y] = await point(tabId, { ref, coordinate });
    await bankFrame(tabId, [x, y]);
    if (data && !isLocalDev((await chrome.tabs.get(tabId)).url)) {
      let secret;
      if (ref) {
        const { frameId, local } = parseRef(ref);
        secret = (await page(tabId, "fieldInfo", { ref: local }, frameId)).secret;
      } else {
        const h = await page(tabId, "frameHere", { x, y });
        if (h.frame) throw new Error("to drop text inside an iframe, give the ref of the element");
        secret = h.secret;
      }
      if (secret) throw new Error(SECRET_FIELD);
    }
    const dragData = { items: Object.entries(data || {}).map(([mimeType, v]) => ({ mimeType, data: String(v) })), files: paths || [], dragOperationsMask: 1 | 2 | 16, ...(files ? { fileData: files.map(whole) } : {}) };
    for (const type of ["dragEnter", "dragOver", "drop"]) await input(tabId, "Input.dispatchDragEvent", { type, x, y, data: dragData });
    await settle(tabId);
    return { dropped: [...(paths || []).map((p) => p.split(/[\\/]/).pop()), ...Object.keys(data || {})], at: ref || coordinate };
  },
  // Recent downloads of this profile; wait: true waits for the newest one (started after `since`) to finish.
  async downloads({ wait: doWait = false, since, timeout = 120, limit = 10 }) {
    if (BROWSER === "safari") throw new Error("Safari doesn't tell Pilot about downloads: files land in the user's Downloads folder");
    if (!chrome.downloads) throw new Error("downloads need the extension reloaded with the downloads permission");
    const fmt = (d) => ({ id: d.id, file: d.filename, state: d.state, sizeKB: Math.round((d.fileSize || d.bytesReceived || 0) / 1024), from: (d.finalUrl || d.url || "").slice(0, 200), started: d.startTime, ...(d.error ? { error: d.error } : {}) });
    const after = since ? new Date(since).getTime() : Date.now() - 2000;
    if (!doWait) return { downloads: (await chrome.downloads.search({ orderBy: ["-startTime"], limit: Math.min(50, limit) })).map(fmt) };
    const t0 = Date.now();
    const lim = Math.min(600, Math.max(5, Number(timeout) || 120)) * 1000;
    while (Date.now() - t0 < lim) {
      if (paused) throw new Error(STOPPED);
      const list = (await chrome.downloads.search({ orderBy: ["-startTime"], limit: 5 })).filter((d) => new Date(d.startTime).getTime() >= after);
      const d = list[0];
      if (d && d.state === "complete") return { download: fmt(d) };
      // No file name yet: the browser is asking the user where to save it, and that window holds up the page.
      if (d && d.state === "in_progress" && !d.filename && Date.now() - new Date(d.startTime).getTime() > 4000) throw new Error(`the browser is asking where to save the file, and only the user can answer: ask them to choose in the Save window. To stop the question: the browser's settings, Downloads, turn off "Ask where to save each file before downloading" (Brave and Vivaldi ask from the start).`);
      if (d && d.state === "interrupted") throw new Error(`download failed: ${d.error} (${d.filename || d.url})`);
      await sleep(500);
    }
    throw new Error(`no download finished within ${lim / 1000}s. The browser may be asking where to save it: then the user has to answer, or turn off "Ask where to save each file" in its settings, Downloads.`);
  },
  async resize_window({ tabId, width, height, reset = false, device, mobile, deviceScaleFactor }) {
    await agentTab(tabId);
    if (CANNOT.phone && (device || mobile)) throw new Error(CANNOT.name + " can't show phone sizes from an extension. Use Pilot in a Chromium browser (Chrome, Edge, Brave...) for that, or give a plain width and height.");
    const { views = {} } = await chrome.storage.local.get("views");
    const had = views[tabId];
    let view = null;
    if (device) {
      const d = DEVICES[String(device).toLowerCase()];
      if (!d) throw new Error(`unknown device "${device}". Use one of: ${Object.keys(DEVICES).join(", ")}, or width/height with mobile: true`);
      view = { ...d, device: String(device).toLowerCase() };
      views[tabId] = view;
    } else if (reset || !width || !height) delete views[tabId];
    else {
      view = { width: Math.max(200, Math.min(2560, Number(width))), height: Math.max(200, Math.min(1600, Number(height))) };
      if (mobile) Object.assign(view, { mobile: true, deviceScaleFactor: Number(deviceScaleFactor) || 2 });
      else if (deviceScaleFactor) view.deviceScaleFactor = Number(deviceScaleFactor);
      views[tabId] = view;
    }
    await chrome.storage.local.set({ views });
    let small = null;
    if (dbg.has(tabId)) {
      const was = (await layout(tabId).catch(() => null)) || {};
      if (had && (had.mobile || had.userAgent) && !(view && view.mobile)) {
        await applyView(tabId, null);
        if (had.userAgent) await applyAgent(tabId, view, ((await chrome.storage.local.get("emus")).emus || {})[tabId]);
      }
      await applyView(tabId, view);
      let m = await layout(tabId).catch(() => null);
      if (!view) {
        // A window too small to work in gets the same bigger page as when Claude first opened the tab.
        const w = await chrome.tabs.get(tabId).then((t) => chrome.windows.get(t.windowId)).catch(() => null);
        // A minimized window can answer with the old size for a while, and then turn out to have none at all (Opera on Windows).
        // Old = the same shape: the phone's own pixels (1179 x 2556) count too.
        const old = (x) => !x || !x.ch || (had && Math.abs(x.cw / x.ch - was.cw / was.ch) < 0.02);
        for (let i = 0; i < 10 && old(m); i++) {
          await sleep(100);
          m = await layout(tabId).catch(() => null);
        }
        if ((old(m) || m.cw < MIN_NATURAL.width || m.ch < MIN_NATURAL.height) && !(w && w.type === "popup")) {
          await applyView(tabId, (small = { ...ROOMY }));
          m = await layout(tabId).catch(() => null);
        }
        await reapplyEmu(tabId);
      }
      if (m && dbg.get(tabId)) dbg.get(tabId).frame = frameFor(m.cw, m.ch);
    }
    return view ? { tabId, viewport: { width: view.width, height: view.height, ...(view.mobile ? { mobile: true, deviceScaleFactor: view.deviceScaleFactor } : {}), ...(view.device ? { device: view.device } : {}) }, note: view.mobile ? "touch input, mobile layout and a phone user agent are on; clicks arrive as taps. Reload the page if it picked desktop markup on load." : undefined } : { tabId, viewport: small || "real window size" };
  },
};

// One command at a time per tab: two sessions (or parallel calls) can't interleave clicks and typing.
const tabQueues = new Map();
const busyTabs = new Map();
function withTabLock(tabId, fn) {
  const prev = tabQueues.get(tabId) || Promise.resolve();
  const run = prev.then(async () => {
    busyTabs.set(tabId, (busyTabs.get(tabId) || 0) + 1);
    try {
      return await fn();
    } finally {
      const n = (busyTabs.get(tabId) || 1) - 1;
      if (n) busyTabs.set(tabId, n);
      else busyTabs.delete(tabId);
    }
  });
  const tail = run.catch(() => {});
  tabQueues.set(tabId, tail);
  tail.then(() => tabQueues.get(tabId) === tail && tabQueues.delete(tabId));
  return run;
}

async function onMessage(msg, from) {
  if (!msg || msg.type !== "call") return;
  const reply = (o) => {
    try {
      from.postMessage(o);
    } catch (e) {} // that host is gone: its caller already got an error
  };
  const fn = commands[msg.cmd];
  const quiet = ["whoami", "reload", "tabs_context", "_pause"].includes(msg.cmd);
  if (!quiet && !msg.cmd.startsWith("_tidy")) lastActivity = Date.now();
  if (!quiet) {
    inflight++;
    clearTimeout(idleTimer);
    badge();
  }
  try {
    if (!fn) throw new Error("unknown command " + msg.cmd);
    await pausedLoaded;
    if (paused && !quiet) throw new Error(STOPPED);
    const args = msg.args || {};
    const run = async () => {
      const result = await fn(args);
      const frameAction =
        (msg.cmd === "computer" && !["screenshot", "zoom"].includes(args.action)) || msg.cmd === "navigate" || (msg.cmd === "tabs_create" && args.url);
      const rec = recOf(args.session);
      const tabId = args.tabId || (result && result.tabId);
      if (rec.on && frameAction && tabId) {
        const drag = result && result.from && result.to ? [...result.from, ...result.to] : null;
        await captureFrame(tabId, frameLabel(msg.cmd, args, result), result && result.at, drag, rec);
      }
      const s = typeof tabId === "number" && dbg.get(tabId);
      if (s && s.dialog && result && typeof result === "object" && !result.dialog)
        result.dialog = `A ${s.dialog.type} dialog is open: "${s.dialog.message}". Call handle_dialog to answer it.`;
      return result;
    };
    // handle_dialog answers a page that is stuck; ask_user_to_sign_in only waits: neither queues behind other calls
    const unqueued = ["handle_dialog", "ask_user_to_sign_in"].includes(msg.cmd);
    const result = typeof args.tabId === "number" && !unqueued ? await withTabLock(args.tabId, run) : await run();
    reply({ type: "result", id: msg.id, ok: true, result });
  } catch (e) {
    const error = paused && !quiet ? STOPPED : String((e && e.message) || e);
    reply({ type: "result", id: msg.id, ok: false, error });
  } finally {
    if (!quiet) {
      inflight = Math.max(0, inflight - 1);
      if (inflight === 0) idleTimer = setTimeout(badge, 1200);
      lastActivity = Date.now();
    }
  }
}
