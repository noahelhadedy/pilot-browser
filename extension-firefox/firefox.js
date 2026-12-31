// Pilot for Firefox. Firefox extensions have no chrome.debugger, so this file answers the same commands with what Firefox
// does offer, and background.js (shared with every other browser) runs on top of it unchanged.
// What that means: clicks and keys are made by script inside the page. Most sites treat them like real ones; a site that
// checks for that (event.isTrusted) can tell, and CSS :hover does not react. What Firefox can't do says so (see CANNOT).
"use strict";
const SAFARI = self.PILOT_SAFARI || null; // the same layer also serves Safari (see safari/safari.mjs)
var chrome = (() => {
  const B = browser;
  const only = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
  const wrap = (base, extra) => new Proxy(base, { get: (t, k) => (k in extra ? extra[k] : typeof t[k] === "function" ? t[k].bind(t) : t[k]) });
  // A new tab first has a tiny made-up size (500x35): a click would land in the wrong place. Wait for the real one.
  const sized = async (id) => {
    for (let i = 0, same = 0, last = ""; i < 40 && same < 2; i++) {
      const t = await B.tabs.get(id).catch(() => null); if (!t) return;
      const w = await B.windows.get(t.windowId).catch(() => null); if (!w) return;
      const now = `${t.width}x${t.height}`; const real = w.height - t.height < 260 && Math.abs(w.width - t.width) < 260; if (!t.active) return; same = now === last && real ? same + 1 : 0; last = now;
      if (same < 2) await new Promise((r) => setTimeout(r, 25));
    }
  };
  // While a tab changes from one page to the next, Firefox has a moment without a page and refuses the script. It hasn't run then: try again.
  const executeScript = async (o) => {
    for (let i = 0; ; i++) try { return await B.scripting.executeScript(o); } catch (e) { if (i === 8 || !/Missing host permission/.test(e.message)) throw e; await new Promise((r) => setTimeout(r, 60)); }
  };
  return wrap(B, {
    scripting: wrap(B.scripting, { executeScript }),
    action: { onClicked: B.browserAction.onClicked, setBadgeText: async (o) => B.browserAction.setBadgeText(o), setBadgeBackgroundColor: async (o) => B.browserAction.setBadgeBackgroundColor(o), setTitle: async (o) => B.browserAction.setTitle(o) },
    identity: { getProfileUserInfo: async () => ({}) },
    notifications: wrap(B.notifications, { create: (id, o) => B.notifications.create(id, only(o, ["type", "iconUrl", "title", "message"])) }),
    windows: wrap(B.windows, { create: async (o) => { const w = await B.windows.create(only(o, ["url", "state", "type", "tabId"])); await sized(w.tabs[0].id); return w; } }),
    tabs: wrap(B.tabs, {
      ungroup: async () => {},
      create: async (o) => { const t = await B.tabs.create(o); if (o.active !== false) await sized(t.id); return t; },
      update: async (id, o) => { const t = await B.tabs.update(id, o); if (o && o.active) await sized(id); return t; },
    }),
    debugger: self.pilotDebugger = {},
  });
})();

(() => {
  const D = self.pilotDebugger;
  const attached = new Map(); // tabId -> { events: page event name, dialog, block, offline, bodies }
  const listeners = [];
  const emit = (tabId, method, params = {}) => { for (const f of listeners) f({ tabId }, method, params); };
  D.onEvent = { addListener: (f) => listeners.push(f) };
  D.onDetach = { addListener() {} };
  D.CANNOT = { name: SAFARI ? "Safari" : "Firefox", emulate: [...(SAFARI ? ["offline", "blockUrls"] : []), "colorScheme", "reducedMotion", "contrast", "forcedColors", "media", "latencyMs", "downloadKbps", "uploadKbps", "geolocation", "timezone", "locale", "userAgent"], phone: true };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function run(tabId, func, args = [], { frameId = 0, world = "ISOLATED" } = {}) {
    const [r] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, func, args, world, injectImmediately: true });
    if (!r) throw new Error("could not run in this page");
    if (r.error) throw new Error(String(r.error.message || r.error));
    return r.result;
  }

  // ---- in the page (isolated world) ----
  const atPoint = (x, y) => {
    let el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot) { const i = el.shadowRoot.elementFromPoint(x, y); if (!i || i === el) break; el = i; }
    // A page that just opened isn't drawn yet, and then nothing is found at any place: try again in a moment.
    if ((!el || el === document.documentElement) && performance.now() < 3000) return { early: true };
    if (!el || !/^I?FRAME$/.test(el.tagName)) return { here: true };
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    return { frameId: browser.runtime.getFrameId(el), x: x - r.left - el.clientLeft - parseFloat(cs.paddingLeft), y: y - r.top - el.clientTop - parseFloat(cs.paddingTop) };
  };
  const focusHere = () => {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el && /^I?FRAME$/.test(el.tagName) ? browser.runtime.getFrameId(el) : 0;
  };
  function mouse(p) {
    const S = (self.__pilotMouse = self.__pilotMouse || { over: null, down: null });
    const deep = (x, y) => { let el = document.elementFromPoint(x, y); while (el && el.shadowRoot) { const i = el.shadowRoot.elementFromPoint(x, y); if (!i || i === el) break; el = i; } return el || document.documentElement; };
    const m = p.modifiers || 0, btn = { left: 0, middle: 1, right: 2 }[p.button] || 0;
    const el = deep(p.x, p.y);
    const init = (o = {}) => ({ bubbles: true, cancelable: true, composed: true, view: window, clientX: p.x, clientY: p.y, screenX: p.x + mozInnerScreenX, screenY: p.y + mozInnerScreenY, altKey: !!(m & 1), ctrlKey: !!(m & 2), metaKey: !!(m & 4), shiftKey: !!(m & 8), button: btn, buttons: p.buttons || 0, detail: p.clickCount || 0, ...o });
    const fire = (t, C, type, o) => t.dispatchEvent(new C(type, init({ ...(C === PointerEvent ? { pointerId: 1, pointerType: "mouse", isPrimary: true, detail: 0 } : {}), ...o })));
    const drag = (t, type) => { const e = new DragEvent(type, init({ dataTransfer: S.data })); t.dispatchEvent(e); return e.defaultPrevented; };
    if (p.type === "mouseMoved") {
      const o = { button: -1 };
      if (S.over !== el) {
        const old = S.over && S.over.isConnected ? S.over : null;
        if (old) { fire(old, PointerEvent, "pointerout", { ...o, relatedTarget: el }); fire(old, MouseEvent, "mouseout", { button: 0, relatedTarget: el }); }
        const up = (e) => { const a = []; for (; e; e = e.parentElement || (e.getRootNode() || {}).host) a.push(e); return a; };
        const was = up(old), now = up(el);
        for (const e of was) if (!now.includes(e)) { fire(e, PointerEvent, "pointerleave", { ...o, bubbles: false }); fire(e, MouseEvent, "mouseleave", { button: 0, bubbles: false }); }
        fire(el, PointerEvent, "pointerover", { ...o, relatedTarget: old }); fire(el, MouseEvent, "mouseover", { button: 0, relatedTarget: old });
        for (const e of now.reverse()) if (!was.includes(e)) { fire(e, PointerEvent, "pointerenter", { ...o, bubbles: false }); fire(e, MouseEvent, "mouseenter", { button: 0, bubbles: false }); }
        S.over = el;
      }
      if (S.dragEl && !S.data) { S.data = new (window.wrappedJSObject || window).DataTransfer(); if (drag(S.dragEl, "dragstart")) S.dragEl = S.data = null; }
      if (S.data) { drag(S.dragEl, "drag"); drag(el, "dragenter"); S.canDrop = drag(el, "dragover"); return; }
      fire(el, PointerEvent, "pointermove", o); fire(el, MouseEvent, "mousemove", { button: 0 });
    } else if (p.type === "mousePressed") {
      S.down = el; S.dragEl = btn === 0 ? el.closest("[draggable=true]") : null; S.data = null;
      if (p.clickCount <= 1) fire(el, PointerEvent, "pointerdown");
      if (!fire(el, MouseEvent, "mousedown")) return;
      let f = el; while (f && !(f.tabIndex >= 0 || f.isContentEditable || (f.tagName === "LABEL" && f.control))) f = f.parentElement || (f.getRootNode() || {}).host;
      if (f && f.tagName !== "LABEL") {
        if (document.activeElement !== f) {
          let told = false; const h = () => (told = true); f.addEventListener("focus", h, { once: true }); f.focus({ preventScroll: true });
          // Firefox keeps focus events back while its window is minimized: tell the page itself.
          if (!told) { f.dispatchEvent(new FocusEvent("focus")); f.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true })); } f.removeEventListener("focus", h);
        }
        try { if ("selectionStart" in f && f.selectionStart != null) { if (p.clickCount >= 3) f.select(); else f.selectionStart = f.selectionEnd = f.value.length; } } catch {}
        if (f.isContentEditable) { const c = document.caretPositionFromPoint ? document.caretPositionFromPoint(p.x, p.y) : document.caretRangeFromPoint(p.x, p.y); if (c) getSelection().collapse(c.offsetNode || c.startContainer, c.offsetNode ? c.offset : c.startOffset); }
      } else if (!f && document.activeElement) document.activeElement.blur();
    } else if (p.type === "mouseReleased") {
      if (S.data) { if (S.canDrop) drag(el, "drop"); drag(S.dragEl, "dragend"); S.data = S.dragEl = null; return; }
      S.dragEl = null;
      if (p.clickCount <= 1) fire(el, PointerEvent, "pointerup"); fire(el, MouseEvent, "mouseup");
      if (!S.down) return;
      let t = el; while (t && !t.contains(S.down) && t !== S.down) t = t.parentElement; S.down = null; if (!t) return;
      if (btn === 2) return void fire(t, PointerEvent, "contextmenu", { detail: 0 });
      if (btn === 1) return void fire(t, PointerEvent, "auxclick", { detail: 1 });
      fire(t, PointerEvent, "click", { detail: p.clickCount }); if (p.clickCount === 2) fire(t, MouseEvent, "dblclick", { detail: 2 });
    } else if (p.type === "mouseWheel") {
      const e = new WheelEvent("wheel", init({ button: 0, detail: 0, deltaX: p.deltaX, deltaY: p.deltaY, deltaMode: 0 })); if (!el.dispatchEvent(e)) return;
      for (let t = el; t; t = t.parentElement || (t.getRootNode() || {}).host) {
        if (t === document.body || t === document.documentElement) break;
        const cs = getComputedStyle(t), a = t.scrollLeft, b = t.scrollTop; if (!/auto|scroll/.test(cs.overflowX + cs.overflowY)) continue;
        t.scrollBy({ left: p.deltaX, top: p.deltaY, behavior: "instant" }); if (t.scrollLeft !== a || t.scrollTop !== b) return;
      }
      window.scrollBy({ left: p.deltaX, top: p.deltaY, behavior: "instant" });
    }
  }
  function key(p) {
    let el = document.activeElement || document.body; while (el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    const m = p.modifiers || 0; const ev = (type, o) => el.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, composed: true, view: window, key: p.key, code: p.code, keyCode: p.windowsVirtualKeyCode, which: p.windowsVirtualKeyCode, altKey: !!(m & 1), ctrlKey: !!(m & 2), metaKey: !!(m & 4), shiftKey: !!(m & 8), ...o }));
    if (p.type === "keyUp") return void ev("keyup");
    if (!ev("keydown")) return;
    const field = /^(INPUT|TEXTAREA)$/.test(el.tagName) && !/^(checkbox|radio|button|submit|reset|file|image|range|color)$/.test(el.type), edit = field || el.isContentEditable, multi = el.tagName === "TEXTAREA" || el.isContentEditable;
    const cmd = (c, v) => document.execCommand(c, false, v);
    if (p.commands) { for (const c of p.commands) if (c === "selectAll" && field) el.select(); else cmd(c); return; }
    if (p.text && !ev("keypress", { charCode: p.key.length === 1 ? p.key.charCodeAt(0) : 0, keyCode: p.key === "Enter" ? 13 : 0 })) return;
    if (m & 7) return;
    if (p.key === "Enter") {
      if (multi) cmd(el.isContentEditable ? "insertParagraph" : "insertText", "\n");
      else if (/^(A|BUTTON|SUMMARY)$/.test(el.tagName) || /^(button|submit|reset|image)$/.test(el.type)) el.click();
      else if (el.form) { const b = [...el.form.elements].find((x) => x.type === "submit" || x.type === "image"); if (b) { if (!b.disabled) b.click(); } else el.form.requestSubmit(); }
    } else if (p.key === " " && !edit) { if (/^(BUTTON|SUMMARY)$/.test(el.tagName) || /^(checkbox|radio|button|submit)$/.test(el.type)) el.click(); else scrollBy({ top: innerHeight * 0.9, behavior: "instant" }); }
    else if (p.text) { if (edit) cmd("insertText", p.text); }
    else if (p.key === "Backspace") { if (edit) cmd("delete"); } else if (p.key === "Delete") { if (edit) cmd("forwardDelete"); }
    else if (p.key === "Tab") {
      const all = [...document.querySelectorAll("a[href],button,input,select,textarea,iframe,summary,[tabindex],[contenteditable]")].filter((e) => e.tabIndex >= 0 && !e.disabled && e.getClientRects().length); const i = all.indexOf(el) + (m & 8 ? -1 : 1); const n = all[(i + all.length) % all.length]; if (n) { n.focus(); if (n.select) n.select(); }
    } else if (/^(Arrow|Home|End|Page)/.test(p.key)) {
      const back = /Left|Up|Home/.test(p.key);
      if (el.tagName === "SELECT" || /^(range|number)$/.test(el.type)) {
        if (el.tagName === "SELECT") el.selectedIndex = Math.max(0, Math.min(el.options.length - 1, p.key === "Home" ? 0 : p.key === "End" ? 1e9 : el.selectedIndex + (back ? -1 : 1))); else /Down|Left/.test(p.key) ? el.stepDown() : el.stepUp();
        for (const t of ["input", "change"]) el.dispatchEvent(new Event(t, { bubbles: true }));
      } else if (field) {
        const v = el.value, line = /Up|Down|Page/.test(p.key), a = el.selectionStart, b = el.selectionEnd; let at = p.key === "Home" ? v.lastIndexOf("\n", a - 1) + 1 : p.key === "End" ? (v.indexOf("\n", b) + 1 || v.length + 1) - 1 : back ? a - 1 : b + 1;
        if (line) { const s = v.lastIndexOf("\n", a - 1) + 1, col = a - s; if (back) { const q = v.lastIndexOf("\n", s - 2) + 1; at = s ? Math.min(q + col, s - 1) : 0; } else { const q = v.indexOf("\n", a); at = q < 0 ? v.length : Math.min(q + 1 + col, (v.indexOf("\n", q + 1) + 1 || v.length + 1) - 1); } }
        at = Math.max(0, Math.min(v.length, at)); m & 8 ? el.setSelectionRange(Math.min(a, at), Math.max(b, at)) : el.setSelectionRange(at, at);
      } else if (el.isContentEditable) getSelection().modify(m & 8 ? "extend" : "move", back ? "backward" : "forward", /Up|Down/.test(p.key) ? "line" : /Home|End/.test(p.key) ? "lineboundary" : "character");
      else { const d = { ArrowDown: [0, 40], ArrowUp: [0, -40], ArrowLeft: [-40, 0], ArrowRight: [40, 0], PageDown: [0, innerHeight * 0.9], PageUp: [0, -innerHeight * 0.9], End: [0, 1e9], Home: [0, -1e9] }[p.key]; scrollBy({ left: d[0], top: d[1], behavior: "instant" }); }
    }
  }
  function insert(text) {
    let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    if (!el || !(el.isContentEditable || /^(INPUT|TEXTAREA)$/.test(el.tagName))) return;
    // Safari needs minutes for a very long text typed the normal way.
    if (/^(INPUT|TEXTAREA)$/.test(el.tagName) && text.length > 2000 && (() => { try { return top.__pilotF; } catch {} })()) {
      try { el.setRangeText(text, el.selectionStart, el.selectionEnd, "end"); el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text })); return; } catch {}
    }
    if (document.execCommand("insertText", false, text)) return;
    if (!("value" in el)) return;
    const P = el.tagName === "TEXTAREA" ? HTMLTextAreaElement : HTMLInputElement, a = el.selectionStart ?? el.value.length, b = el.selectionEnd ?? a;
    Object.getOwnPropertyDescriptor(P.prototype, "value").set.call(el, el.value.slice(0, a) + text + el.value.slice(b)); try { el.setSelectionRange(a + text.length, a + text.length); } catch {}
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
  }
  function dropHere(x, y, type, items, files) {
    let el = document.elementFromPoint(x, y); while (el && el.shadowRoot) { const i = el.shadowRoot.elementFromPoint(x, y); if (!i || i === el) break; el = i; }
    if (!el) throw new Error("nothing at that place"); const dt = new DataTransfer();
    for (const i of items) dt.setData(i.mimeType, i.data);
    for (const f of files) { const s = atob(f.data), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); dt.items.add(new File([u], f.name, { type: f.mimeType })); }
    el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: dt }));
    if (type === "drop" && items.length && el.isConnected && (el.isContentEditable || /^(INPUT|TEXTAREA)$/.test(el.tagName))) { el.focus(); document.execCommand("insertText", false, (items.find((i) => i.mimeType === "text/plain") || items[0]).data); }
  }
  // ---- in the page's own world ----
  async function evaluate(code) {
    const show = (v) => {
      if (v === undefined) return { type: "undefined" };
      if (typeof v === "function" || typeof v === "symbol") return { type: typeof v, description: String(v) };
      if (typeof v === "bigint") return { type: "bigint", description: v + "n" };
      if (v && v.nodeType) return { type: "object", subtype: "node", description: v.nodeType === 1 ? v.tagName.toLowerCase() + (v.id ? "#" + v.id : "") + [...v.classList].map((c) => "." + c).join("") : v.nodeName };
      try { const s = JSON.stringify(v); return s === undefined ? { type: "undefined" } : { type: typeof v, value: JSON.parse(s) }; } catch { return { type: "object", description: String(v) }; }
    };
    const bad = (e) => ({ error: e && e.name ? `${e.name}: ${e.message}` : String(e) });
    const AF = (async () => {}).constructor; let f;
    try { f = new AF(`return (${code}\n)`); } catch (e) {
      if (!(e instanceof SyntaxError)) return { csp: true };
      try { return show(await (0, eval)(code)); } catch (e2) { if (!(e2 instanceof SyntaxError) || !/\bawait\b/.test(code)) return bad(e2); }
      const cut = Math.max(code.trimEnd().replace(/;$/, "").lastIndexOf(";"), code.trimEnd().lastIndexOf("\n"));
      try { f = new AF(`${code.slice(0, cut + 1)}\nreturn (${code.slice(cut + 1).trimEnd().replace(/;$/, "")}\n)`); } catch { try { f = new AF(code); } catch (e3) { return bad(e3); } }
    }
    try { return show(await f()); } catch (e) { return bad(e); }
  }
  function hookPage(name, dialogUrl) {
    if (window[Symbol.for(name)]) return; Object.defineProperty(window, Symbol.for(name), { value: 1 });
    const send = (d) => window.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(d) }));
    const fmt = (a) => { try { return typeof a === "string" ? a : a instanceof Error ? a.stack || String(a) : typeof a === "object" && a ? JSON.stringify(a) : String(a); } catch { return String(a); } };
    for (const l of ["log", "info", "warn", "error", "debug"]) { const o = console[l]; console[l] = function (...a) { try { send({ level: l === "warn" ? "warning" : l, text: a.map(fmt).join(" ") }); } catch {} return o.apply(this, a); }; }
    addEventListener("error", (e) => e.message && send({ level: "error", text: "Uncaught " + (e.error && e.error.stack ? `${e.error}\n${e.error.stack}` : e.message) })); addEventListener("unhandledrejection", (e) => send({ level: "error", text: "Uncaught (in promise) " + fmt(e.reason) }));
    // A page waits for the answer to alert/confirm/prompt. Pilot holds a request of its own open until Claude answers;
    // it never leaves the computer.
    const ask = (type, message, def) => { try { const x = new XMLHttpRequest(); x.open("GET", `${location.origin}${dialogUrl}?${encodeURIComponent(JSON.stringify({ type, message: String(message ?? ""), def }))}`, false); x.send(); return JSON.parse(x.responseText); } catch { return { ok: false }; } };
    // See D.unsaved. A page that comes back from the history starts afresh: whatever was in it was asked about when it was left.
    const USED = Symbol.for("pilot-used"); for (const t of ["mousedown", "keydown", "input"]) addEventListener(t, () => { window[USED] = true; try { top[USED] = true; } catch {} }, true);
    addEventListener("pageshow", (e) => { if (e.persisted) window[USED] = false; });
    const open0 = window.open;
    // Firefox blocks popups after a click that wasn't made by hand: Pilot then opens the page in a tab of Claude's window.
    window.open = function (u, ...a) { const w = open0.call(this, u, ...a); if (!w && u) try { send({ open: new URL(u, document.baseURI).href }); } catch {} return w; };
    if (!dialogUrl) {
      // Safari: nothing can hold the page while Claude thinks. The answer is the one Claude gave beforehand (handle_dialog), else Cancel.
      const say = (type, message, def) => { const k = Symbol.for(name + "a"), a = window[k] || { ok: type === "alert" }; if (type !== "alert") window[k] = null; send({ dialog: { type, message: String(message ?? ""), def, ok: a.ok } }); return a; };
      window.alert = (m) => void say("alert", m); window.confirm = (m) => say("confirm", m).ok === true; window.prompt = (m, d = "") => { const r = say("prompt", m, String(d)); return r.ok ? r.text ?? String(d) : null; };
      // "Leave this page?" would stop Safari until somebody answers it by hand. Pilot asks the page itself before it goes (D.unsaved), so Safari doesn't.
      addEventListener("beforeunload", (e) => { if (!e.isTrusted) return; window.__pilotNav = Date.now(); e.stopImmediatePropagation(); }, true);
      const stays = () => { const e = document.createEvent("BeforeUnloadEvent"); e.initEvent("beforeunload", false, true); return !window.dispatchEvent(e) || !!e.returnValue; };
      const going = (e) => { if (!e.defaultPrevented) window.__pilotGo = Date.now(); }; addEventListener("submit", going); addEventListener("click", (e) => { const l = e.composedPath().find((x) => x.tagName === "A" && x.href); if (!l) return; if (!e.isTrusted && !e.defaultPrevented && l.target !== "_blank" && !l.hasAttribute("download") && l.href.split("#")[0] !== location.href.split("#")[0] && stays()) { e.preventDefault(); window.__pilotStay = 1; } going(e); });
      // A link to a new tab only works in Safari after a click made by hand: Pilot opens it instead.
      addEventListener("click", (e) => { const l = e.composedPath().find((x) => x.tagName === "A" && x.href); if (e.isTrusted || !l || e.defaultPrevented || !/^https?:/.test(l.href) || !(l.target === "_blank" || e.metaKey)) return; e.preventDefault(); send({ open: l.href }); });
      // Safari blocks windows a script opens without a real click: Pilot opens the page as a tab of Claude's instead.
      window.open = (u) => { const url = new URL(u || "about:blank", document.baseURI).href; if (/^https?:/.test(url)) send({ open: url }); return { closed: false, close() { this.closed = true; }, focus() {}, blur() {}, postMessage() {}, location: { href: url } }; };
      let n = 0; const net = (o) => send({ net: o }), short = (b) => (typeof b === "string" ? b : b instanceof URLSearchParams ? String(b) : undefined);
      const f0 = window.fetch; window.fetch = async function (u, o = {}) { const id = "f" + performance.timeOrigin + ++n; try { const q = u instanceof Request ? u : null; net({ id, method: String(o.method || (q && q.method) || "GET").toUpperCase(), url: new URL(q ? q.url : u, document.baseURI).href, body: short(o.body), headers: Object.fromEntries(new Headers(o.headers || (q && q.headers) || {})) }); } catch {} try { const r = await f0.apply(this, arguments); const h = Object.fromEntries(r.headers); net({ id, status: r.status, type: (h["content-type"] || "").split(";")[0], headers: h }); r.clone().text().then((t) => net({ id, done: t.slice(0, 200000) }), () => net({ id, done: "" })); return r; } catch (e) { net({ id, fail: String(e) }); throw e; } };
      const X = XMLHttpRequest.prototype, o0 = X.open, s0 = X.send; X.open = function (m, u) { this.__pilot = { id: "x" + performance.timeOrigin + ++n, method: String(m).toUpperCase(), url: new URL(u, document.baseURI).href }; return o0.apply(this, arguments); };
      X.send = function (b) { const q = this.__pilot; if (q) { net({ ...q, body: short(b), headers: {} }); this.addEventListener("loadend", () => { if (!this.status) return net({ id: q.id, fail: "failed" }); net({ id: q.id, status: this.status, type: (this.getResponseHeader("content-type") || "").split(";")[0], headers: Object.fromEntries(this.getAllResponseHeaders().trim().split(/\r?\n/).map((l) => [l.split(":")[0], l.slice(l.indexOf(":") + 1).trim()])) }); let t = ""; try { t = this.responseText.slice(0, 200000); } catch {} net({ id: q.id, done: t }); }); } return s0.apply(this, arguments); };
      return;
    }
    window.alert = (m) => void ask("alert", m); window.confirm = (m) => ask("confirm", m).ok === true; window.prompt = (m, d = "") => { const r = ask("prompt", m, String(d)); return r.ok ? r.text ?? String(d) : null; };
  }
  function hookRelay(name) { if (self["__p" + name]) return; self["__p" + name] = 1; window.addEventListener(name, (e) => browser.runtime.sendMessage({ pilot: name, d: e.detail }).catch(() => {})); }

  // ---- wiring ----
  const DIALOG = SAFARI ? null : "/.pilot-" + Math.random().toString(36).slice(2, 10);
  const hook = async (tabId, frameId) => {
    const s = attached.get(tabId); if (!s) return; const target = { tabId, ...(frameId === undefined ? { allFrames: true } : { frameIds: [frameId] }) };
    await browser.scripting.executeScript({ target, func: hookRelay, args: [s.events], injectImmediately: true }).catch(() => {});
    await browser.scripting.executeScript({ target, func: hookPage, args: [s.events, DIALOG], world: "MAIN", injectImmediately: true }).catch(() => {});
  };
  browser.runtime.onMessage.addListener((m, from) => {
    const s = from.tab && attached.get(from.tab.id); if (!s || !m || m.pilot !== s.events) return; const d = JSON.parse(m.d);
    if (d.net) return void netEvent(from.tab.id, d.net);
    if (d.dialog) { emit(from.tab.id, "Runtime.consoleAPICalled", { type: "log", args: [{ type: "string", value: `[Pilot] the page showed ${d.dialog.type}(${JSON.stringify(d.dialog.message)}) and got ${d.dialog.ok ? "OK" : "Cancel"}` }] }); return; }
    if (d.open) { if (/^https?:/.test(d.open)) browser.tabs.create({ url: d.open, windowId: from.tab.windowId, active: false, openerTabId: from.tab.id }).catch(() => {}); return; }
    emit(from.tab.id, "Runtime.consoleAPICalled", { type: d.level, args: [{ type: "string", value: d.text }] });
  });
  const nav = browser.webNavigation;
  nav.onBeforeNavigate.addListener((d) => { if (d.frameId === 0 && attached.has(d.tabId)) { emit(d.tabId, "Page.frameRequestedNavigation", { frameId: "main" }); emit(d.tabId, "Page.frameStartedLoading", { frameId: "main" }); } });
  nav.onCommitted.addListener((d) => { if (!attached.has(d.tabId)) return; hook(d.tabId, d.frameId); if (d.frameId === 0) attached.get(d.tabId).used = false; if (d.frameId === 0) emit(d.tabId, "Page.frameNavigated", { frame: { id: "main" } }); });
  // Safari's or Firefox's own error page is there now, with nothing to lose. (If the page stayed after all, it remembers by itself.)
  nav.onErrorOccurred.addListener((d) => { if (d.frameId === 0 && attached.has(d.tabId)) attached.get(d.tabId).used = false; });
  for (const e of [nav.onCompleted, nav.onErrorOccurred]) e.addListener((d) => { if (d.frameId === 0 && attached.has(d.tabId)) emit(d.tabId, "Page.frameStoppedLoading", { frameId: "main" }); });

  // Safari: the page's own fetch and XHR calls (see hookPage). Other browsers see every request from outside.
  const seen = new Map();
  function netEvent(tabId, n) {
    if (n.method) { seen.set(n.id, {}); if (seen.size > 500) seen.delete(seen.keys().next().value); emit(tabId, "Network.requestWillBeSent", { requestId: n.id, type: "Fetch", request: { method: n.method, url: n.url, headers: n.headers, postData: n.body, hasPostData: !!n.body } }); }
    else if (n.status) emit(tabId, "Network.responseReceived", { requestId: n.id, response: { status: n.status, mimeType: n.type, headers: n.headers } });
    else if (n.fail) emit(tabId, "Network.loadingFailed", { requestId: n.id, errorText: n.fail });
    else { const e = seen.get(n.id); if (e) e.body = n.done; emit(tabId, "Network.loadingFinished", { requestId: n.id }); }
  }
  const quiet = { addListener() {} };
  const wr = browser.webRequest || { onBeforeRequest: quiet, onSendHeaders: quiet, onHeadersReceived: quiet, onCompleted: quiet, onErrorOccurred: quiet }, ALL = { urls: ["<all_urls>"] }; const reqs = new Map();
  const TYPE = { main_frame: "Document", sub_frame: "Document", xmlhttprequest: "XHR", image: "Image", imageset: "Image", font: "Font", stylesheet: "Stylesheet", script: "Script", media: "Media", websocket: "WebSocket" };
  const globs = (list) => list.map((g) => new RegExp("^" + g.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$"));
  wr.onBeforeRequest.addListener((d) => {
    const s = attached.get(d.tabId); if (!s) return {};
    const u = new URL(d.url);
    if (u.pathname === DIALOG) {
      const q = JSON.parse(decodeURIComponent(u.search.slice(1)));
      return new Promise((res) => { s.answer = (a) => { s.answer = null; res({ redirectUrl: "data:application/json," + encodeURIComponent(JSON.stringify(a)) }); }; emit(d.tabId, "Page.javascriptDialogOpening", { type: q.type, message: q.message, defaultPrompt: q.def }); });
    }
    const id = d.requestId; const raw = d.requestBody && (d.requestBody.raw ? new TextDecoder().decode(new Uint8Array(d.requestBody.raw.flatMap((r) => (r.bytes ? [...new Uint8Array(r.bytes)] : [])))) : d.requestBody.formData && new URLSearchParams(Object.entries(d.requestBody.formData).flatMap(([k, v]) => v.map((x) => [k, x]))).toString());
    const e = { headers: {} }; reqs.set(id, e); if (reqs.size > 1500) reqs.delete(reqs.keys().next().value);
    emit(d.tabId, "Network.requestWillBeSent", { requestId: id, type: TYPE[d.type] || "Other", request: { method: d.method, url: d.url, headers: e.headers, postData: raw || undefined, hasPostData: !!raw } });
    if (s.offline || (s.block && s.block.some((r) => r.test(d.url)))) return { cancel: true };
    if (d.type === "xmlhttprequest") try {
      const f = wr.filterResponseData(id), parts = []; let size = 0;
      f.ondata = (x) => { f.write(x.data); if (size < 2e6) { parts.push(new Uint8Array(x.data)); size += x.data.byteLength; } }; f.onstop = () => { f.close(); const all = new Uint8Array(size); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; } e.body = new TextDecoder().decode(all); }; f.onerror = () => {};
    } catch {}
    return {};
  }, ALL, ["blocking", "requestBody"]);
  const hdr = (list) => Object.fromEntries((list || []).map((h) => [h.name, h.value]));
  wr.onSendHeaders.addListener((d) => { const e = reqs.get(d.requestId); if (e) Object.assign(e.headers, hdr(d.requestHeaders)); }, ALL, ["requestHeaders"]);
  wr.onHeadersReceived.addListener((d) => { if (attached.has(d.tabId)) { const h = hdr(d.responseHeaders); emit(d.tabId, "Network.responseReceived", { requestId: d.requestId, response: { status: d.statusCode, mimeType: (Object.entries(h).find(([k]) => k.toLowerCase() === "content-type") || [, ""])[1].split(";")[0], headers: h } }); } }, ALL, ["responseHeaders"]);
  wr.onCompleted.addListener((d) => attached.has(d.tabId) && emit(d.tabId, "Network.loadingFinished", { requestId: d.requestId }), ALL);
  wr.onErrorOccurred.addListener((d) => attached.has(d.tabId) && emit(d.tabId, "Network.loadingFailed", { requestId: d.requestId, errorText: d.error }), ALL);
  browser.tabs.onRemoved.addListener((id) => attached.delete(id));

  D.attach = async ({ tabId }) => { if (attached.has(tabId)) return; attached.set(tabId, { events: "p" + Math.random().toString(36).slice(2) }); await hook(tabId); };
  D.detach = async ({ tabId }) => { const s = attached.get(tabId); if (s && s.answer) s.answer({ ok: false }); attached.delete(tabId); };
  // Would the page ask "Leave site?" (unsaved input)? Like the browser, only when something was clicked or typed there since it loaded.
  // The page itself remembers that (hookPage), so it still counts after Pilot was idle, and when the user did the typing.
  D.unsaved = async (tabId) => {
    const used = !!(attached.get(tabId) || {}).used;
    const ask = (used) => { if (!used && !window[Symbol.for("pilot-used")]) return false; const e = document.createEvent("BeforeUnloadEvent"); e.initEvent("beforeunload", false, true); return !window.dispatchEvent(e) || !!e.returnValue; };
    for (let i = 0; ; i++) {
      try { return await run(tabId, ask, [used], { world: "MAIN" }); } catch (e) {
        if (i < 3) { await sleep(150); continue; }
        if (!used) return false; // nothing was done there: an error page, or a page closed to scripts
        throw new Error(`Pilot could not check whether this page has unsaved input (${e.message}), so Claude stayed on it. Call navigate again with force: true only if nothing there can be lost or the user agreed to lose it.`);
      }
    }
  };
  // The frame that has the keyboard focus (iframes inside iframes too).
  D.focusedFrame = async (tabId) => { let f = 0; for (let i = 0; i < 6; i++) { const n = await run(tabId, focusHere, [], { frameId: f }); if (!n || n < 0) break; f = n; } return f; };
  const inFrame = async (tabId, x, y) => { let f = 0; for (let i = 0, late = 0; i < 6; i++) { const r = await run(tabId, atPoint, [x, y], { frameId: f }); if (r.early) { if (++late > 10) break; await sleep(50); i--; continue; } if (r.here || !(r.frameId > 0)) break; f = r.frameId; x = r.x; y = r.y; } return { frameId: f, x, y }; };
  const b64blob = async (blob) => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };

  const does = {
    "Page.getFrameTree": async () => ({ frameTree: { frame: { id: "main" } } }),
    "Page.getLayoutMetrics": async (t) => {
      const m = await run(t, () => ({ w: document.documentElement.clientWidth || innerWidth, h: innerHeight, x: scrollX, y: scrollY, sw: document.documentElement.scrollWidth, sh: document.documentElement.scrollHeight }));
      return { cssVisualViewport: { clientWidth: m.w, clientHeight: m.h, pageX: m.x, pageY: m.y }, cssContentSize: { width: m.sw, height: m.sh } };
    },
    "Page.captureScreenshot": async (t, p) => {
      if (SAFARI) return SAFARI.picture(t, p);
      const dpr = await run(t, () => devicePixelRatio); const c = p.clip; const jpeg = p.format === "jpeg";
      const url = await browser.tabs.captureTab(t, { format: jpeg ? "jpeg" : "png", ...(jpeg ? { quality: p.quality || 88 } : {}), ...(c ? { rect: { x: Math.round(c.x), y: Math.round(c.y), width: Math.round(c.width), height: Math.round(c.height) }, scale: (c.scale || 1) * dpr } : {}) });
      if (p.format !== "webp") return { data: url.slice(url.indexOf(",") + 1) };
      const bmp = await createImageBitmap(await (await fetch(url)).blob()); const k = new OffscreenCanvas(bmp.width, bmp.height); k.getContext("2d").drawImage(bmp, 0, 0); return { data: await b64blob(await k.convertToBlob({ type: "image/webp", quality: 0.88 })) };
    },
    "Page.printToPDF": async () => { throw new Error(`${D.CANNOT.name} can't print to a file from here`); },
    "Page.handleJavaScriptDialog": async (t, p) => { if (SAFARI) { await run(t, (k, a) => { window[Symbol.for(k)] = a; }, [attached.get(t).events + "a", { ok: !!p.accept, text: p.promptText }]); return; } const s = attached.get(t); if (s && s.answer) s.answer({ ok: !!p.accept, text: p.promptText }); emit(t, "Page.javascriptDialogClosed"); },
    "Runtime.evaluate": async (t, p) => {
      if (p.expression === "0") return void (await run(t, () => 0)) || { result: { type: "number", value: 0 } };
      let r = SAFARI ? await SAFARI.evaluate(t, p.expression) : await run(t, evaluate, [p.expression], { world: "MAIN" });
      if (r && r.csp) {
        // The site forbids eval in its own world: run it next to the page instead, with the page's own variables in reach.
        const code = `(async () => { const v = await (async function () { with (window.wrappedJSObject) { return (${p.expression}\n); } })(); return { type: v === undefined ? "undefined" : typeof v, value: v && v.nodeType ? undefined : v === undefined ? undefined : JSON.parse(JSON.stringify(v)), description: v && v.nodeType ? v.nodeName.toLowerCase() : undefined }; })()`;
        try { [r] = await browser.tabs.executeScript(t, { code, matchAboutBlank: true }); } catch (e) { r = { error: `${e.message || e} (this site allows only a single expression here)` }; }
      }
      return r.error ? { exceptionDetails: { text: r.error }, result: {} } : { result: r };
    },
    "Input.dispatchMouseEvent": async (t, p) => {
      const s = attached.get(t) || {}; let at = p.type === "mouseReleased" && s.pressed ? null : await inFrame(t, p.x, p.y);
      if (!at) at = { ...(await inFrame(t, p.x, p.y)) }; if (p.type === "mousePressed") s.pressed = at.frameId;
      await run(t, mouse, [{ ...p, x: at.x, y: at.y }], { frameId: at.frameId }); if (p.type === "mouseReleased") await sleep(40); // a link starts loading just after the click
    },
    "Input.dispatchKeyEvent": async (t, p) => { await run(t, key, [p], { frameId: await D.focusedFrame(t) }); if (p.key === "Enter" && p.type === "keyUp") await sleep(40); },
    "Input.insertText": async (t, p) => { await run(t, insert, [p.text], { frameId: await D.focusedFrame(t) }); },
    // In the page's own world: it can only read files that were made there.
    "Input.dispatchDragEvent": async (t, p) => { const at = await inFrame(t, p.x, p.y); await run(t, dropHere, [at.x, at.y, { dragEnter: "dragenter", dragOver: "dragover", drop: "drop" }[p.type], p.data.items, p.type === "drop" ? p.data.fileData || [] : []], { frameId: at.frameId, world: "MAIN" }); },
    "Network.getResponseBody": async (t, p) => { const e = reqs.get(p.requestId) || seen.get(p.requestId); if (!e || e.body === undefined) throw new Error(D.CANNOT.name + " keeps bodies only for fetch and XHR requests"); return { body: e.body, base64Encoded: false }; },
    "Network.setBlockedURLs": async (t, p) => { const s = attached.get(t); if (s) s.block = p.urls.length ? globs(p.urls) : null; },
    "Network.emulateNetworkConditions": async (t, p) => { const s = attached.get(t); if (s) s.offline = p.offline; },
    // A normal size (not a phone): Firefox resizes Claude's own window.
    "Emulation.setDeviceMetricsOverride": async (t, p) => {
      const { windowId } = await browser.tabs.get(t); const size = () => run(t, () => [innerWidth, innerHeight]);
      // The frame around the page differs per system: set, measure, correct.
      let now = await size();
      for (let i = 0; i < 4 && (now[0] !== p.width || now[1] !== p.height); i++) {
        const o = await browser.windows.get(windowId), before = String(now);
        // Never far from what was asked, even when the page answers late with its old size.
        const near = (v, want) => Math.max(want, Math.min(want + 260, v));
        await browser.windows.update(windowId, { width: near(o.width + p.width - now[0], p.width), height: near(o.height + p.height - now[1], p.height) });
        for (let k = 0; k < 12; k++) { await sleep(50); now = await size(); if (String(now) !== before) { await sleep(60); now = await size(); break; } }
      }
      const w = await browser.windows.get(windowId); if (w.state !== "minimized") await browser.windows.update(windowId, { state: "minimized" });
      if (now[0] !== p.width || now[1] !== p.height) throw new Error(`${D.CANNOT.name} made the page ${now[0]}x${now[1]}, the closest it can get to ${p.width}x${p.height} here`);
    },
  };
  const NOTHING = /^(Page\.enable|Network\.enable|Log\.enable|Runtime\.(enable|releaseObject)|Emulation\.(setFocusEmulationEnabled|clearDeviceMetricsOverride|setTouchEmulationEnabled)|Network\.setUserAgentOverride)$/;
  D.sendCommand = async ({ tabId }, method, params = {}) => {
    if (!attached.has(tabId)) throw new Error("Debugger is not attached to the tab");
    if (/^Input\./.test(method) && params.type !== "mouseMoved") attached.get(tabId).used = true;
    if (does[method]) {
      const r = (await does[method](tabId, params)) || {};
      if (SAFARI && (params.type === "mouseReleased" || (params.type === "keyUp" && params.key === "Enter"))) await SAFARI.acted(tabId);
      return r;
    }
    if (NOTHING.test(method)) return {};
    throw new Error(`${method} is not available in ${D.CANNOT.name}`);
  };
})();
