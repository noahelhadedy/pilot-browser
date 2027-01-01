#!/usr/bin/env node
// Pilot: MCP server (stdio, zero dependencies). One per stream, bound to ONE Chrome profile:
//   node mcp.mjs --email you@gmail.com
// Other browsers than Google Chrome have their name at the end: --email you@gmail.com+edge
// It only talks to that profile's own local socket, which only that profile's extension opens,
// so one MCP can never touch another profile.
// Tool names and inputs mirror the official Claude in Chrome extension.
import net from "node:net";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import readline from "node:readline";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { MAC, BROWSERS, address, canConnect as reachable, splitId, profileDir, openCommand, inRoots } from "../shared/platform.mjs";
import { VERSION, checkDaily, notice } from "../shared/update.mjs";

const argEmail = (() => {
  const i = process.argv.indexOf("--email");
  return i >= 0 ? process.argv[i + 1] : null;
})();
if (!argEmail) {
  process.stderr.write("usage: mcp.mjs --email <chrome profile email>\n");
  process.exit(2);
}
const ME = splitId(argEmail);
const BROWSER = BROWSERS[ME.browser].name;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canConnect = () => reachable(argEmail);
// If the browser (or just this profile) is closed, open it in the BACKGROUND and wait for the bridge.
let lastLaunch = 0;
// The code stamp in background.js on disk vs. what the profile runs: reload a stale extension (only when idle).
const BG_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", BROWSERS[ME.browser].firefox ? "extension-firefox" : "extension", "background.js");
const SAFARI_APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "safari", "safari.mjs");
let stampChecked = false; // true once this profile runs the code on disk
let stampTriedAt = 0;
async function checkStamp() {
  if (Date.now() - stampTriedAt < 120000) return; // busy last time: try again in 2 minutes
  stampTriedAt = Date.now();
  let disk;
  try { disk = (fs.readFileSync(BG_FILE, "utf8").match(/const CODE_STAMP = "([^"]+)"/) || [])[1]; } catch { return; }
  if (!disk) return;
  const w = await rawCall("whoami", {}).catch(() => null);
  if (!w) return;
  if (w.codeStamp === disk) { stampChecked = true; return; }
  if (w.stoppedByUser) return;
  if (w.idleMs != null && w.idleMs < 60000) return; // busy: don't pull the extension out from under running work
  stampChecked = true;
  await rawCall("reload", {}).catch(() => {});
  await sleep(1500);
  for (let i = 0; i < 40; i++) {
    if (await canConnect()) {
      const w2 = await rawCall("whoami", {}).catch(() => null);
      if (w2) return;
    }
    await sleep(500);
  }
}
async function ensureConnected() {
  if (await canConnect()) {
    if (!stampChecked) await checkStamp();
    return;
  }
  stampChecked = false; // the profile is starting up: it may come up with Chrome's cached old code
  stampTriedAt = 0;
  // A socket that doesn't answer: the extension is restarting and reconnects by itself within ~10 s.
  // No socket at all: the profile isn't running (Pilot closes Claude's idle window, and a profile with no window
  // shuts down), so after 3 s it gets opened in the background.
  const restarting = !!address(argEmail);
  for (let i = 0; i < (restarting ? 24 : 6); i++) {
    await sleep(500);
    if (await canConnect()) return;
  }
  if (BROWSERS[ME.browser].safari) {
    spawn(process.execPath, [SAFARI_APP], { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
    for (let i = 0; i < 60; i++) { await sleep(500); if (await canConnect()) return; }
    throw new Error("Pilot could not reach Safari. Ask the user to run Pilot's installer again with --browser safari and to follow the steps it shows.");
  }
  // Opening Firefox would not help: it forgets an add-on loaded by hand when it closes.
  if (BROWSERS[ME.browser].firefox) throw new Error('Firefox is closed, or Pilot is not loaded in it. Ask the user to open Firefox and load Pilot again: about:debugging#/runtime/this-firefox, "Load Temporary Add-on", then the manifest.json in Pilot/extension-firefox in their home folder.');
  const dir = profileDir(argEmail);
  // On a Mac a window that the browser opens by itself jumps to the front, even in the background. So it starts with no
  // window there, and Pilot makes Claude's minimized one when a tab is needed. (Not Vivaldi: it comes to the front either way.)
  const quiet = MAC && ME.browser !== "vivaldi";
  const open = dir && openCommand(argEmail, dir, ...(quiet ? [] : ["https://pilot.invalid/wake"]));
  if (!open) throw new Error(ME.email.startsWith("profile-")
    ? `${BROWSER} is closed, or Pilot is off in this profile. Ask the user to open ${BROWSER} with that profile. (With several profiles, Pilot can only open the ones that are signed in to the browser.)`
    : `No ${BROWSER} profile is signed in as ${ME.email}, so it can't be opened.`);
  if (Date.now() - lastLaunch > 60000) {
    lastLaunch = Date.now();
    // Elsewhere Pilot turns the window the browser opens for this address into Claude's minimized window at once.
    // .invalid never resolves: nothing goes on the network.
    spawn(open.cmd, open.args, { detached: true, stdio: "ignore" }).on("error", () => {}).unref();
  }
  // A busy Mac can take most of a minute. Wait for it: opening a window instead would put the browser in the user's face.
  const secs = quiet ? 60 : 25;
  for (let i = 0; i < secs * 2; i++) {
    await sleep(500);
    if (await canConnect()) {
      await checkStamp();
      return;
    }
  }
  throw new Error(`Opened ${BROWSER} profile "${dir}" (${ME.email}) in the background, but the bridge did not connect within ${secs} s. Check that the "Pilot" extension is loaded and enabled in that profile.`);
}

// One id per Claude session (this server process): it goes along with every call (GIF recordings are kept per session).
const SESSION = Math.random().toString(36).slice(2, 6);

async function call(cmd, args, timeoutMs = 90000) {
  await ensureConnected();
  return rawCall(cmd, args, timeoutMs);
}
function rawCall(cmd, args, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(address(argEmail) || "pilot-is-not-running");
    sock.setEncoding("utf8"); // Arabic text split across chunks must not turn into garbage
    let buf = "";
    let answered = false;
    const timer = setTimeout(() => { sock.destroy(); reject(new Error(`${cmd} timed out`)); }, timeoutMs);
    sock.on("close", () => {
      if (answered) return;
      clearTimeout(timer);
      reject(new Error(`the connection to ${BROWSER} profile ${ME.email} closed before ${cmd} finished (the browser restarted the extension's helper?). Try again.`));
    });
    sock.on("connect", () => sock.write(JSON.stringify({ id: 1, cmd, args }) + "\n"));
    sock.on("data", (d) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      clearTimeout(timer);
      answered = true;
      sock.end();
      const res = JSON.parse(buf.slice(0, i));
      res.ok ? resolve(res.result) : reject(new Error(res.error || "failed"));
    });
    sock.on("error", (e) => { clearTimeout(timer); reject(new Error(`cannot reach ${BROWSER} profile ${ME.email}: ${e.message}`)); });
  });
}

const tabId = { type: "number", description: "Tab id from tabs_context or tabs_create. Only tabs in Claude's window can be used." };
const coord = { type: "array", items: { type: "number" }, description: "[x, y] in the pixels of the latest screenshot" };
const obj = (properties, required = []) => ({ type: "object", properties, required });

const TOOLS = [
  { name: "tabs_context", description: "List the tabs in Claude's window (a minimized Chrome window that never takes focus). all=true lists every tab of this profile.", inputSchema: obj({ all: { type: "boolean" } }) },
  { name: "tabs_create", description: "Open a new tab in Claude's window, optionally at a URL (waits for load). Returns tabId. Close tabs you open when you're done.", inputSchema: obj({ url: { type: "string" } }) },
  { name: "tabs_close", description: "Close one of Claude's tabs.", inputSchema: obj({ tabId }, ["tabId"]) },
  { name: "tabs_adopt", description: "Move one of the user's own tabs (tabId from tabs_context all=true) into Claude's window so Claude can act on it. Only when the user asked to work on that tab.", inputSchema: obj({ tabId }, ["tabId"]) },
  { name: "navigate", description: "Go to a URL in a tab, or \"back\" / \"forward\". Waits for load. tabId may be left out (outside browser_batch): this session's last tab is used, or a new one is opened. newTab: true opens the URL in a new tab and returns its tabId. If the page asks \"Leave site?\" (unsaved changes) the navigation is cancelled with an error; set force: true only if that input is yours or the user agreed to lose it. Banking, payments, crypto and trading sites are blocked.", inputSchema: obj({ tabId, url: { type: "string" }, newTab: { type: "boolean" }, force: { type: "boolean" } }, ["url"]) },
  {
    name: "computer",
    description: "Mouse/keyboard/screenshot on a tab with real (trusted) input. On busy social, marketplace and search sites actions are spaced out (about one a second, 30 a minute per site), so those calls take longer.\n* screenshot: image of the page; its pixels are the coordinate frame (coordinateFrame in the result). scale (0.1-1) returns a smaller image for fewer tokens; coordinates stay in the full frame. save_to_disk: true also saves it to ~/Downloads and returns the path.\n* left_click / right_click / double_click / triple_click / hover: at coordinate or ref.\n* type: text (each \\n presses Enter).\n* key: space-separated keys or combos, e.g. \"Enter\", \"Backspace Backspace\", \"cmd+a\"; repeat for many.\n* scroll: scroll_direction up/down/left/right, scroll_amount ticks (default 3), at coordinate (default center).\n* left_click_drag: start_coordinate to coordinate.\n* zoom: region [x0,y0,x1,y1] at higher resolution.\n* scroll_to: bring ref into view.\n* wait: duration seconds (max 30).",
    inputSchema: obj({
      tabId,
      action: { type: "string", enum: ["screenshot", "left_click", "right_click", "double_click", "triple_click", "type", "key", "scroll", "left_click_drag", "hover", "wait", "zoom", "scroll_to"] },
      coordinate: coord,
      start_coordinate: coord,
      ref: { type: "string", description: "Element ref like ref_12 from read_page or find (instead of coordinate)" },
      text: { type: "string" },
      modifiers: { type: "string", description: "e.g. \"shift\", \"cmd+shift\"" },
      scroll_direction: { type: "string", enum: ["up", "down", "left", "right"] },
      scroll_amount: { type: "number" },
      region: { type: "array", items: { type: "number" } },
      repeat: { type: "number" },
      duration: { type: "number" },
      scale: { type: "number", description: "screenshot/zoom only: 0.1-1, smaller image; coordinates stay in the full frame" },
      save_to_disk: { type: "boolean", description: "screenshot/zoom only: also save the image to ~/Downloads (to show it to the user)" },
      action_summary: { type: "string", description: "A few words on what this action does (shown in GIF recordings), e.g. 'Opens the Filters menu'" },
    }, ["tabId", "action"]),
  },
  { name: "read_page", description: "Accessibility-style tree of the page with element refs (ref_N) for computer/form_input. filter=interactive for only clickable/typeable elements. ref_id/depth to focus.", inputSchema: obj({ tabId, filter: { type: "string", enum: ["all", "interactive"] }, depth: { type: "number" }, ref_id: { type: "string" }, max_chars: { type: "number" } }, ["tabId"]) },
  { name: "find", description: "Find elements with natural language, by purpose or text, across the page and its iframes: e.g. \"search bar\", \"login button\", \"email field\", \"close dialog\", \"second product title\", \"زرار تسجيل الدخول\". Understands synonyms (sign in = log in), role words (button, link, field, checkbox, image, heading...), position (top, bottom, left, right) and order (first, second, last). Put exact text in quotes. Best matches first, up to 20, with refs.", inputSchema: obj({ tabId, query: { type: "string" } }, ["tabId", "query"]) },
  { name: "form_input", description: "Set the value of an input, textarea, select (option value or text) or checkbox/radio (true/false) by ref.", inputSchema: obj({ tabId, ref: { type: "string" }, value: {}, action_summary: { type: "string" } }, ["tabId", "ref", "value"]) },
  { name: "get_page_text", description: "Visible text of the page (article/main first, then body).", inputSchema: obj({ tabId, max_chars: { type: "number" } }, ["tabId"]) },
  { name: "javascript_tool", description: "Run JavaScript in the page (main world, REPL semantics: top-level await, last expression is returned). For inspection and debugging. Strings that could hold a credential (tokens, keys, cookies, session ids) come back as [BLOCKED]; read pages with get_page_text or read_page.", inputSchema: obj({ tabId, text: { type: "string" }, ref: { type: "string", description: "optional: run text as a function on this element, e.g. (el) => el.getBoundingClientRect() (like Playwright's evaluate with an element)" } }, ["tabId", "text"]) },
  { name: "read_console_messages", description: "Console messages and errors captured since Claude attached to the tab.", inputSchema: obj({ tabId, onlyErrors: { type: "boolean" }, pattern: { type: "string" }, limit: { type: "number" }, clear: { type: "boolean" } }, ["tabId"]) },
  { name: "read_network_requests", description: "Network requests captured since Claude attached to the tab (filter with urlPattern or regex; skipStatic hides images, fonts, CSS and scripts that loaded fine). With requestId: method, URL, status, request headers and body, response headers and body (or only one with part). Credentials in headers and bodies come back as [BLOCKED].", inputSchema: obj({ tabId, urlPattern: { type: "string" }, regex: { type: "string" }, skipStatic: { type: "boolean" }, limit: { type: "number" }, requestId: { type: "string" }, part: { type: "string", enum: ["request-headers", "request-body", "response-headers", "response-body"] } }, ["tabId"]) },
  { name: "file_upload", description: "Put local files (absolute paths on this computer) into a file input by ref.", inputSchema: obj({ tabId, ref: { type: "string" }, paths: { type: "array", items: { type: "string" } } }, ["tabId", "ref", "paths"]) },
  { name: "upload_image", description: "Upload an image into a page: a screenshot by imageId (from computer screenshot/zoom) or a local file by path (under 700 KB). Target a file input by ref, or a drag & drop area by coordinate.", inputSchema: obj({ tabId, imageId: { type: "string" }, path: { type: "string", description: "absolute path of a local image (instead of imageId)" }, ref: { type: "string" }, coordinate: coord, filename: { type: "string" } }, ["tabId"]) },
  { name: "gif_creator", description: "Record Claude's browser actions as an animated GIF. start_recording, then every computer (except screenshot) and navigate action adds a frame, with orange click circles, red drag arrows, action labels (action_summary when given), a progress bar and a Claude watermark. export saves the GIF to ~/Downloads and returns its path. stop_recording keeps frames, clear discards them.", inputSchema: obj({ action: { type: "string", enum: ["start_recording", "stop_recording", "export", "clear"] }, tabId, filename: { type: "string" }, download: { type: "boolean" }, options: { type: "object", properties: { showClickIndicators: { type: "boolean" }, showDragPaths: { type: "boolean" }, showActionLabels: { type: "boolean" }, showProgressBar: { type: "boolean" }, showWatermark: { type: "boolean" }, quality: { type: "number", description: "1-30, lower = better colours, slower (default 10)" } } } }, ["action"]) },
  { name: "ask_user_to_sign_in", description: "Use when a site needs a password or a 2-step code (Pilot never types those). Sends the user a notification; clicking it brings this tab in front of them so Chrome fills their saved password and they press Sign in. Waits up to ~3 minutes until they are signed in, minimizes the window again and returns signedIn; if it returns waiting, call it again. Also tell the user in chat which site is waiting.", inputSchema: obj({ tabId, why: { type: "string", description: "One short line for the notification: what Claude is doing on that site." } }, ["tabId"]) },
  { name: "handle_dialog", description: "Accept or dismiss an alert/confirm/prompt that the page opened.", inputSchema: obj({ tabId, accept: { type: "boolean" }, promptText: { type: "string" } }, ["tabId"]) },
  { name: "resize_window", description: "Emulate a viewport for responsive checks (pages normally keep the real window's size, which looks natural to sites). width/height, or device: iphone, iphone-pro-max, android, ipad (phone size, retina, touch, mobile user agent), or width/height with mobile: true. Applies to one tab (default: the tab this session used last). reset: true goes back to the real size; do that when done.", inputSchema: obj({ tabId, width: { type: "number" }, height: { type: "number" }, device: { type: "string", enum: ["iphone", "iphone-pro-max", "android", "ipad"] }, mobile: { type: "boolean" }, deviceScaleFactor: { type: "number" }, reset: { type: "boolean" } }) },
  { name: "wait_for", description: "Wait until text shows up on the page (text), goes away (textGone), a network response whose URL contains `url` arrives, or just `time` seconds pass. timeout: seconds (default 30, max 180).", inputSchema: obj({ tabId, text: { type: "string" }, textGone: { type: "string" }, url: { type: "string" }, time: { type: "number" }, timeout: { type: "number" } }) },
  { name: "emulate", description: "Change what the page sees, for one tab (kept until reset): CSS media (colorScheme light/dark, reducedMotion reduce/no-preference, contrast more/no-preference, forcedColors active/none, media screen/print), network (offline, latencyMs, downloadKbps, uploadKbps), geolocation {latitude, longitude, accuracy}, timezone (IANA, e.g. Asia/Riyadh), locale (e.g. ar-SA), userAgent, blockUrls (URL patterns with * to block, e.g. *.doubleclick.net*). null clears one setting; reset: true clears all.", inputSchema: obj({ tabId, colorScheme: { type: ["string", "null"] }, reducedMotion: { type: ["string", "null"] }, contrast: { type: ["string", "null"] }, forcedColors: { type: ["string", "null"] }, media: { type: ["string", "null"] }, offline: { type: ["boolean", "null"] }, latencyMs: { type: ["number", "null"] }, downloadKbps: { type: ["number", "null"] }, uploadKbps: { type: ["number", "null"] }, geolocation: { type: ["object", "null"] }, timezone: { type: ["string", "null"] }, locale: { type: ["string", "null"] }, userAgent: { type: ["string", "null"] }, blockUrls: { type: ["array", "null"], items: { type: "string" } }, reset: { type: "boolean" } }) },
  { name: "page_screenshot", description: "Save a screenshot as a file (PNG by default): the visible part, the whole scrollable page (fullPage: true) or one element (ref). Returns where it was saved plus a small preview. scale: css (default, 1 px per CSS px) or device (retina). path: where to save (a folder or a file under Documents, Downloads, Desktop, Pictures or a temp folder; default ~/Downloads). For clicking use computer screenshot instead.", inputSchema: obj({ tabId, fullPage: { type: "boolean" }, ref: { type: "string" }, format: { type: "string", enum: ["png", "jpeg", "webp"] }, scale: { type: "string", enum: ["css", "device"] }, path: { type: "string" } }) },
  { name: "save_pdf", description: "Save the page as a PDF file (default ~/Downloads, or path). If Chrome can't print here it saves an image PDF of the whole page.", inputSchema: obj({ tabId, landscape: { type: "boolean" }, printBackground: { type: "boolean" }, path: { type: "string" } }) },
  { name: "drop", description: "Drop local files (absolute paths, any size) and/or data ({\"text/plain\": \"hi\", \"text/uri-list\": \"https://...\"}) onto an element, as if dragged in from the desktop. Target by ref or coordinate.", inputSchema: obj({ tabId, ref: { type: "string" }, coordinate: coord, paths: { type: "array", items: { type: "string" } }, data: { type: "object" } }) },
  { name: "fill_form", description: "Fill several fields in one call: fields = [{ref, value, type?}] (type checkbox/radio takes \"true\"/\"false\"; a select takes the option text or value; a multi-select takes a list). Stops at the first field that fails.", inputSchema: obj({ tabId, fields: { type: "array", items: { type: "object", properties: { ref: { type: "string" }, name: { type: "string" }, type: { type: "string" }, value: {} }, required: ["ref", "value"] } } }, ["fields"]) },
  { name: "downloads", description: "This profile's recent downloads (file path, state, size). wait: true waits until the newest download started after `since` (ISO time or ms; default: now) has finished, up to timeout seconds (default 120): click the download link first, then call this.", inputSchema: obj({ wait: { type: "boolean" }, since: { type: ["string", "number"] }, timeout: { type: "number" }, limit: { type: "number" } }) },
  { name: "run_script", description: "Run a JavaScript snippet that drives Pilot step by step with logic: loops, conditions, retries, many pages. It has no access to files, other programs or the network. It gets `pilot(toolName, input)` (any Pilot tool, returns its result), `tabId` (this session's last tab), `sleep(ms)` and `log(...)`. Write a function body with `return` (or an async function). Every step still goes through Pilot's safety rules. Use it when browser_batch isn't enough (like Playwright's run_code). timeout: seconds (default 120, max 900).", inputSchema: obj({ code: { type: "string" }, tabId, timeout: { type: "number" } }, ["code"]) },
  { name: "whoami", description: "Which Chrome profile (Google account email) this server controls, and the extension version.", inputSchema: obj({}) },
  { name: "reload_extension", description: "Reload the bridge extension from disk after its code was updated.", inputSchema: obj({}) },
  {
    name: "browser_batch",
    description: "Run several browser tool calls in ONE round trip, in order; it stops at the first error. Each item is {name, input}, the same input the tool takes alone (inside a batch, page tools need an explicit tabId; navigate's newTab isn't allowed). Use it whenever you can predict two or more steps, e.g. click a field, type, press Enter, screenshot. Coordinates in a batch refer to the screenshot taken before the batch. browser_batch can't be nested.",
    inputSchema: obj({ actions: { type: "array", items: { type: "object", properties: { name: { type: "string" }, input: { type: "object" } }, required: ["name", "input"] } } }, ["actions"]),
  },
];
const CMD = { reload_extension: "reload" };

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf", txt: "text/plain", csv: "text/csv", json: "application/json", mp4: "video/mp4", zip: "application/zip" };
const SMALL = 700 * 1024; // Chrome caps one native message to the extension at 1 MB
function readSmall(p) {
  const st = fs.statSync(p);
  if (st.size > SMALL) throw new Error(`${path.basename(p)} is ${Math.round(st.size / 1024)} KB; this route takes files under 700 KB`);
  const ext = path.extname(p).slice(1).toLowerCase();
  return { name: path.basename(p), mimeType: MIME[ext] || "application/octet-stream", data: fs.readFileSync(p).toString("base64") };
}
// Files Claude may put into a page: normal user folders only, never keys, credentials or hidden files.
function checkLocalFile(p) {
  if (typeof p !== "string" || !path.isAbsolute(p)) throw new Error(`"${p}" must be an absolute path`);
  let real;
  try { real = fs.realpathSync.native(p); } catch { throw new Error(`${p} does not exist`); }
  const inRoot = inRoots(real);
  const segs = real.split(path.sep).filter(Boolean);
  const secret = segs.some((x) => x.startsWith(".")) ||
    /(^|[._-])(id_rsa|id_ed25519|id_ecdsa|credentials?|secrets?|private[._-]?key)([._-]|$)|\.(pem|key|p12|pfx|keychain(-db)?|kdbx|ovpn)$/i.test(path.basename(real));
  if (!inRoot || secret) throw new Error(`${p}: Claude can only upload normal files from Documents, Downloads, Desktop, Pictures, Movies, Music or a temp folder, and never keys, credentials or hidden files`);
  return real;
}
// Local files the extension can't read itself: send their bytes when the route needs them.
async function prepare(name, a) {
  if ((name === "file_upload" || name === "drop") && Array.isArray(a.paths)) a = { ...a, paths: a.paths.map(checkLocalFile) };
  if (name === "upload_image" && a.path && !a.imageId) a = { ...a, file: readSmall(checkLocalFile(a.path)), path: undefined };
  // Into an iframe, and everywhere in Firefox, the extension needs the bytes themselves: they go over in parts.
  if (((name === "file_upload" && /^ref_\d+-\d+$/.test(a.ref || "")) || ((BROWSERS[ME.browser].firefox || BROWSERS[ME.browser].safari) && (name === "file_upload" || name === "drop"))) && Array.isArray(a.paths)) {
    const files = [];
    for (const p of a.paths) {
      const st = fs.statSync(p);
      if (st.size > 60 * 1024 * 1024) throw new Error(`${path.basename(p)} is ${Math.round(st.size / 1048576)} MB; this route takes files up to 60 MB`);
      const part = crypto.randomUUID(), data = fs.readFileSync(p).toString("base64");
      for (let i = 0; i < data.length; i += 800000) await call("_part", { id: part, data: data.slice(i, i + 800000) });
      files.push({ name: path.basename(p), mimeType: MIME[path.extname(p).slice(1).toLowerCase()] || "application/octet-stream", part });
    }
    a = { ...a, files };
  }
  return a;
}
// The extension returns {__file:{name,data}} for downloads (GIF export): write it to ~/Downloads.
async function saveFiles(r, wantPath) {
  if (r && r.__pdfFromJpeg) {
    const j = r.__pdfFromJpeg;
    r = { ...r, __file: { name: j.name, data: jpegToPdf(Buffer.from(j.data, "base64"), j.width, j.height).toString("base64") } };
    delete r.__pdfFromJpeg;
  }
  if (!r || !r.__file) return r;
  let out = outPath(wantPath, r.__file.name);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (fs.existsSync(out)) out = out.replace(/(\.[^.\\/]+)?$/, (m) => `-${Date.now()}${m}`);
  fs.writeFileSync(out, Buffer.from(r.__file.data, "base64"));
  const rest = { ...r };
  delete rest.__file;
  return { saved: out, sizeKB: Math.round(fs.statSync(out).size / 1024), ...rest };
}
// Where a file Claude asked for goes: ~/Downloads by default, or a folder/file under the normal user folders.
function outPath(want, name) {
  if (!want) return path.join(os.homedir(), "Downloads", name);
  if (typeof want !== "string" || !path.isAbsolute(want)) throw new Error(`path "${want}" must be absolute`);
  const isDir = (want.endsWith("/") || want.endsWith(path.sep)) || (fs.existsSync(want) && fs.statSync(want).isDirectory());
  const dir = isDir ? want : path.dirname(want);
  let real;
  try { real = fs.realpathSync.native(dir); } catch { throw new Error(`folder ${dir} does not exist`); }
  const ok = inRoots(real) && !real.split(path.sep).some((x) => x.startsWith("."));
  if (!ok) throw new Error(`${want}: Claude saves files only under Documents, Downloads, Desktop, Pictures, Movies, Music or a temp folder`);
  return isDir ? path.join(real, name) : path.join(real, path.basename(want));
}
// A one-page PDF around a JPEG (used when Chrome can't print to PDF in a visible window).
function jpegToPdf(jpg, w, h) {
  const k = Math.min(0.75, 14400 / w, 14400 / h);
  const pw = (w * k).toFixed(2), ph = (h * k).toFixed(2);
  const parts = [];
  const offs = [];
  let len = 0;
  const add = (b) => { b = Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1"); parts.push(b); len += b.length; };
  add("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const obj2 = (n, body) => { offs[n] = len; add(`${n} 0 obj\n${body}\nendobj\n`); };
  obj2(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj2(2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj2(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  offs[4] = len;
  add(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`);
  add(jpg);
  add("\nendstream\nendobj\n");
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  obj2(5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  const xref = len;
  add(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => String(offs[n]).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

// Several Claude sessions can share one profile's Claude window: each server remembers the tabs IT opened
// and tabs_context marks them, so a session doesn't drive another session's tab by mistake.
const mine = new Set();
function markMine(name, r) {
  if ((name === "tabs_create" || name === "tabs_adopt") && r && typeof r.tabId === "number") mine.add(r.tabId);
  if (name === "tabs_close" && r && typeof r.closed === "number") mine.delete(r.closed);
  if (name === "tabs_context" && r && Array.isArray(r.tabs))
    r = { ...r, tabs: r.tabs.map((t) => ({ ...t, openedByThisSession: mine.has(t.tabId) })), note: "Use only the tabs this session opened (openedByThisSession is true) unless the user asked you to work on another tab." };
  return r;
}

// Mask credentials in JS results, console and network output, like the official extension's [BLOCKED: ...].
const SENS = /^(pass|password|passwd|passcode|secret|token|apikey|api_key|access_key|accesskey|auth|authorization|session|sessionid|session_id|sessid|sid|cookie|csrf|xsrf|signature|sig|otp|pin|private_key|client_secret|refresh_token|access_token|id_token|bearer|jwt|key)$/;
function sensitiveName(k, withCode = false) {
  const parts = String(k).replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_\-.\s]+/).filter(Boolean);
  if (withCode && parts.join("_") === "code") return true;
  return parts.some((p, i) => SENS.test(p) || (i + 1 < parts.length && SENS.test(p + "_" + parts[i + 1])));
}
function redact(text, src = "") {
  if (typeof text !== "string" || !text) return text;
  let t = text
    .replace(/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{6,}/g, "[BLOCKED: JWT]")
    .replace(/\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/g, "[BLOCKED: key]")
    .replace(/\bsk-[A-Za-z0-9_-]{20,}/g, "[BLOCKED: key]")
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/g, "[BLOCKED: token]")
    .replace(/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[BLOCKED: token]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[BLOCKED: key]")
    .replace(/\bAIza[0-9A-Za-z_-]{35}\b/g, "[BLOCKED: key]")
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{12,}/g, "$1 [BLOCKED]")
    // name=value in URLs, form bodies and cookie strings
    .replace(/([?&;\s"'(]|^)([A-Za-z0-9_.\-]{2,40})=([^&;\s"'<>)]{4,})/g, (m, pre, k, v) => (sensitiveName(k, true) ? `${pre}${k}=[BLOCKED]` : m))
    // "key": "value" in JSON
    .replace(/"([A-Za-z0-9_.\-]{2,40})"(\s*:\s*)"([^"]{4,})"/g, (m, k, sep) => (sensitiveName(k) ? `"${k}"${sep}"[BLOCKED]"` : m));
  // Reading cookies or web storage: every value is masked (auth cookies often have opaque names like li_at).
  if (/cookie/i.test(src)) t = t.replace(/([A-Za-z0-9_.\-]{1,60})=([^;\s"']{3,})/g, "$1=[BLOCKED]");
  if (/localStorage|sessionStorage|indexedDB/i.test(src)) t = t.replace(/[A-Za-z0-9_\-+\/=.]{32,}/g, "[BLOCKED]");
  return t;
}
function deepRedact(v, src) {
  if (typeof v === "string") return redact(v, src);
  if (Array.isArray(v)) return v.map((x) => deepRedact(x, src));
  if (v && typeof v === "object") {
    const o = {};
    for (const [k, x] of Object.entries(v)) o[k] = k === "image" || k === "__file" ? x : deepRedact(x, src);
    return o;
  }
  return v;
}
function redactResult(name, args, r) {
  if (!r || typeof r !== "object") return r;
  return deepRedact(r, name === "javascript_tool" ? String(args.text || "") : "");
}
// Screenshot to show the user: saved next to the GIFs in ~/Downloads.
function saveShot(name, args, r) {
  if (name !== "computer" || !args.save_to_disk || !r || !r.image) return r;
  fs.mkdirSync(path.join(os.homedir(), "Downloads"), { recursive: true });
  const out = path.join(os.homedir(), "Downloads", `screenshot-${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`);
  fs.writeFileSync(out, Buffer.from(r.image.data, "base64"));
  return { ...r, savedTo: out };
}

// Runs one tool (also used by browser_batch).
let lastTab = null; // the tab this session used last: navigate without tabId goes there
async function runTool(name, args) {
  args = { ...(args || {}) };
  if (name === "run_script") return runScript(args);
  if (name === "fill_form") return fillForm(args);
  args.session = SESSION;
  if (["resize_window", "wait_for", "emulate", "page_screenshot", "save_pdf", "drop"].includes(name) && typeof args.tabId !== "number") {
    if (lastTab == null) throw new Error(`${name} needs a tabId`);
    args.tabId = lastTab;
  }
  const wantPath = args.path;
  if (name === "page_screenshot" || name === "save_pdf") delete args.path;
  if (name === "navigate") {
    if (args.newTab) {
      if (args.inBatch) throw new Error("navigate newTab isn't allowed inside browser_batch: open the tab first");
      const r = markMine("tabs_create", await call("tabs_create", { url: args.url, session: SESSION }));
      lastTab = r.tabId;
      return r;
    }
    if (typeof args.tabId !== "number") {
      if (args.inBatch) throw new Error("inside browser_batch navigate needs an explicit tabId");
      if (args.url === "back" || args.url === "forward") throw new Error("back/forward needs tabId");
      const ctx = await call("tabs_context", {});
      const tab = ctx.tabs.find((t) => t.tabId === lastTab) || ctx.tabs.find((t) => mine.has(t.tabId));
      if (!tab) {
        const r = markMine("tabs_create", await call("tabs_create", { url: args.url, session: SESSION }));
        lastTab = r.tabId;
        return { ...r, note: "Opened a new tab for this session (tabId above). Close it when you're done." };
      }
      args.tabId = tab.tabId;
    }
  }
  delete args.inBatch;
  if (typeof args.tabId === "number") lastTab = args.tabId;
  args = await prepare(name, args);
  // Long text gets more time.
  const chars = String((name === "computer" && args.action === "type" ? args.text : name === "form_input" ? args.value : "") ?? "").length;
  const long = { ask_user_to_sign_in: 200000, wait_for: (Math.min(180, Number(args.timeout) || 30) + 15) * 1000 + (Number(args.time) || 0) * 1000, downloads: args.wait ? (Math.min(600, Number(args.timeout) || 120) + 15) * 1000 : 30000, page_screenshot: 120000, save_pdf: 150000 };
  const r = await call(CMD[name] || name, args, long[name] || 90000 + chars * 200);
  return redactResult(name, args, saveShot(name, args, markMine(name, await saveFiles(r, wantPath))));
}

async function fillForm({ tabId: tid, fields }) {
  if (!Array.isArray(fields) || !fields.length) throw new Error("fields must be a non-empty list of {ref, value}");
  const done = [];
  for (const f of fields) {
    const ref = f.ref || f.target;
    let v = f.value;
    if (["checkbox", "radio"].includes(f.type) && typeof v === "string") v = v.toLowerCase() === "true";
    try {
      await runTool("form_input", { tabId: tid, ref, value: v });
    } catch (e) {
      throw new Error(`field ${f.name || ref} failed: ${e.message || e}${done.length ? ` (filled before it: ${done.join(", ")})` : ""}`);
    }
    done.push(f.name || ref);
  }
  return { filled: done };
}
function stripImages(v, depth = 0) {
  if (depth > 8 || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) return v.map((x) => stripImages(x, depth + 1));
  const o = {};
  for (const [k, x] of Object.entries(v)) o[k] = k === "image" && x && x.data ? "[image omitted]" : stripImages(x, depth + 1);
  return o;
}
// The script runs in its own thread, in an empty JavaScript context: only pilot, sleep and log are there (no files,
// processes or network), and the thread is ended at the timeout, so an endless loop can't freeze Pilot. Only JSON
// text crosses the border. This keeps honest scripts in their lane; Node's vm is not a hard security wall.
const SANDBOX = `
const { workerData, parentPort } = require("node:worker_threads");
const vm = require("node:vm");
const ctx = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
const boot = vm.runInContext(${JSON.stringify(`(function (post, tabId) {
  "use strict";
  let n = 0;
  const waiting = new Map();
  const ask = (kind, a) => new Promise((ok, no) => { waiting.set(++n, [ok, no]); post(JSON.stringify([kind, n, a])); });
  const show = (x) => { if (typeof x === "string") return x; try { return JSON.stringify(x) ?? String(x); } catch (e) { return String(x); } };
  const pilot = (tool, input) => ask("pilot", [String(tool), input ?? {}]);
  const sleep = (ms) => ask("sleep", Number(ms) || 0);
  const log = (...a) => { post(JSON.stringify(["log", 0, a.map(show).join(" ")])); };
  globalThis.console = { log, info: log, warn: log, error: log };
  return {
    answer(text) { const [id, ok, v] = JSON.parse(text); const w = waiting.get(id); waiting.delete(id); if (w) ok ? w[0](v) : w[1](new Error(v)); },
    run(fn) { fn(pilot, tabId, sleep, log).then((v) => post(JSON.stringify(["done", 0, v])), (e) => post(JSON.stringify(["error", 0, String((e && e.message) || e)]))).catch((e) => post(JSON.stringify(["error", 0, "the result can't be sent back: " + e.message]))); },
  };
})`)}, ctx);
const side = boot((text) => { try { parentPort.postMessage(text); } catch {} }, workerData.tabId);
parentPort.on("message", (text) => side.answer(text));
try { side.run(vm.runInContext(workerData.src, ctx)); } catch (e) { parentPort.postMessage(JSON.stringify(["error", 0, String((e && e.message) || e)])); }
`;
async function runScript({ code, tabId: tid, timeout = 120 }) {
  if (typeof code !== "string" || !code.trim()) throw new Error("code is required");
  const src = code.trim();
  if (/\bimport(\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*[(.]/.test(src)) throw new Error("import isn't available in run_script");
  const isFn = /^(async\s+)?(function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(src);
  const body = isFn ? `return await (${src}\n)(pilot, tabId, { sleep, log });` : src;
  const logs = [];
  let steps = 0;
  const pilot = async (tool, input) => {
    const name = String(tool).replace(/^mcp__[^_]+(?:_[^_]+)*__/, "").replace(/_mcp$/, "");
    if (name === "run_script" || name === "browser_batch") throw new Error(`${name} can't be called inside run_script`);
    if (!TOOLS.find((t) => t.name === name)) throw new Error(`unknown tool ${tool}`);
    steps++;
    return runTool(name, input);
  };
  const lim = Math.min(900, Math.max(5, Number(timeout) || 120)) * 1000;
  const t0 = Date.now();
  const w = new Worker(SANDBOX, { eval: true, env: {}, resourceLimits: { maxOldGenerationSizeMb: 256 }, workerData: { src: `(async function (pilot, tabId, sleep, log) {\n${body}\n})`, tabId: typeof tid === "number" ? tid : lastTab } });
  let timer;
  try {
    const result = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`run_script timed out after ${lim / 1000}s (steps already sent keep their effect)`)), lim);
      w.on("error", (e) => reject(e));
      w.on("exit", () => reject(new Error("the script ended early")));
      w.on("message", async (text) => {
        const [kind, id, a] = JSON.parse(text);
        if (kind === "done") return resolve(a);
        if (kind === "error") return reject(new Error(a));
        if (kind === "log") return void (logs.length < 200 && logs.push(String(a).slice(0, 2000)));
        let ans;
        try {
          if (kind === "sleep") await sleep(Math.min(a, lim));
          ans = [id, true, kind === "pilot" ? stripImages(await pilot(a[0], a[1])) : null];
        } catch (e) {
          ans = [id, false, String(e.message || e)];
        }
        w.postMessage(JSON.stringify(ans));
      });
    });
    return { result: stripImages(result), steps, seconds: Math.round((Date.now() - t0) / 100) / 10, ...(logs.length ? { logs } : {}) };
  } catch (e) {
    throw new Error(`${e.message || e}${logs.length ? "\nlogs:\n" + logs.join("\n") : ""} (after ${steps} step(s))`);
  } finally {
    clearTimeout(timer);
    w.terminate();
  }
}

async function runBatch(actions) {
  if (!Array.isArray(actions) || !actions.length) throw new Error("actions must be a non-empty list of {name, input}");
  const content = [];
  for (let i = 0; i < actions.length; i++) {
    const raw = String((actions[i] && actions[i].name) || "");
    const name = raw.replace(/^mcp__[^_]+(?:_[^_]+)*__/, "").replace(/_mcp$/, "");
    const input = (actions[i] && actions[i].input) || {};
    const label = `[${i + 1}/${actions.length}] ${name}${input.action ? " " + input.action : ""}`;
    try {
      if (name === "browser_batch") throw new Error("browser_batch can't be nested");
      if (!TOOLS.find((t) => t.name === name)) throw new Error(`unknown tool ${raw}`);
      const r = await runTool(name, name === "navigate" ? { ...input, inBatch: true } : input);
      content.push({ type: "text", text: label }, ...toContent(r));
    } catch (e) {
      content.push({ type: "text", text: `${label} failed: ${String(e.message || e)}\nStopped here; ${actions.length - i - 1} later action(s) were not run.` });
      return { content, isError: true };
    }
  }
  return { content };
}

function reply(id, result) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n"); }
function fail(id, code, message) { process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n"); }

function toContent(r) {
  if (r && r.image) {
    const meta = { ...r };
    delete meta.image;
    return [{ type: "image", data: r.image.data, mimeType: r.image.mimeType }, { type: "text", text: JSON.stringify(meta) }];
  }
  if (r && typeof r.text === "string" && Object.keys(r).length === 1) return [{ type: "text", text: r.text }];
  return [{ type: "text", text: typeof r === "string" ? r : JSON.stringify(r, null, 2) }];
}

const rl = readline.createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (!msg || typeof msg !== "object") return;
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;
  if (method === "initialize") {
    return reply(id, {
      protocolVersion: (params && params.protocolVersion) || "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "pilot", version: VERSION },
      instructions: `Drives the user's real ${BROWSER} profile ${ME.email} (its logins) through the "Pilot" extension, like Claude in Chrome. Claude's tabs live in a minimized window that never takes focus. Start with tabs_context or tabs_create, then read_page/find/screenshot, then computer/form_input. Prefer refs from find/read_page over guessed coordinates. Refs inside iframes look like ref_<frame>-<n> and work with every tool that takes a ref; javascript_tool runs in the top page only. Use browser_batch whenever you can predict two or more steps, and run_script when the steps need logic (loops, conditions, several tabs at once with Promise.all: different tabs run in parallel). Playwright-style tools are here too: wait_for (text, text gone, a network response, time), fill_form, drop (files or data, any size), page_screenshot (full page or one element, saved as a file), save_pdf, emulate (dark mode, print, reduced motion, offline/slow network, location, time zone, language, user agent, blocked URLs), resize_window device (iphone, android, ipad), downloads (wait for a file), read_network_requests with headers and bodies. If Chrome or this profile is closed, the first call opens it in the background by itself. On social, marketplace and search sites (LinkedIn, Instagram, X, Upwork, Google search...) actions are spaced out and capped per minute; don't try to work around that. Many of these sites restrict automation in their terms: do only what the user asked for there, never bulk actions. Banking, payments, crypto and trading sites are blocked: the user does those themselves. If a call says the user stopped Claude (toolbar button), stop and ask them. While Claude works, Chrome shows a yellow "started debugging this browser" bar; it goes away 2 minutes after the last action. When the task is done, close every tab you opened (tabs_close): Pilot closes Claude's window by itself after 2 idle minutes (Claude's leftover pages after 30), and a profile the user isn't using then shuts down; the next call opens it again in the background. Signed out of a site that offers "Continue/Sign in with Google": click it and, on Google's account page (often a popup: tabs_context lists it as popupFromClaude), pick only this profile's own account ${argEmail}, never another. Stop and ask the user instead when Google asks for a password or a 2-step code, when a screen asks to give the site access to the Google account for the first time, or when continuing would create a new account on the site. A site that needs a username and password is the user's to sign in to: Pilot refuses to type into password, code and card fields, so call ask_user_to_sign_in on that tab (it notifies them and waits) and tell them in chat which site it is.`,
    });
  }
  if (method === "ping") return reply(id, {});
  if (method === "tools/list") return reply(id, { tools: TOOLS });
  if (method === "tools/call") {
    const name = params && params.name;
    if (!TOOLS.find((t) => t.name === name)) return fail(id, -32602, `unknown tool ${name}`);
    try {
      const args = (params && params.arguments) || {};
      if (name === "browser_batch") return reply(id, await runBatch(args.actions));
      const content = toContent(await runTool(name, args));
      checkDaily();
      const news = notice();
      if (news) content.push({ type: "text", text: news });
      return reply(id, { content });
    } catch (e) {
      return reply(id, { content: [{ type: "text", text: String(e.message || e) }], isError: true });
    }
  }
  return fail(id, -32601, `method not found: ${method}`);
});
