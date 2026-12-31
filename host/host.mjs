// Pilot: native messaging host. Chrome starts one per profile when the extension connects.
// stdin/stdout = Chrome native messaging (4-byte little-endian length + JSON). Never print anything else to stdout.
// It opens a local socket for this profile (a Unix socket, or a named pipe on Windows; see shared/platform.mjs) that
// server/mcp.mjs connects to. Socket lines are newline-delimited JSON: {id, cmd, args} -> {id, ok, result|error}.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { WIN, RUN_DIR as DIR, BROWSERS, makeId, marker } from "../shared/platform.mjs";

// The installer registers Pilot once per browser and names it here (--browser edge).
const argBrowser = (() => { const i = process.argv.indexOf("--browser"); return i >= 0 ? process.argv[i + 1] : "chrome"; })();
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DIR, 0o700);
const LOG = path.join(DIR, "host.log");
const log = (...a) => fs.appendFileSync(LOG, `${new Date().toISOString()} [${process.pid}] ${a.join(" ")}\n`);

let server = null;
let sockPath = null; // the socket file, or on Windows the small file that names the pipe
let mine = null; // how to tell OUR file: a newer host may have replaced it by the time this one exits
let nextId = 1;
const pending = new Map(); // host id -> {sock, clientId}

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

const fingerprint = () => { try { return WIN ? fs.readFileSync(sockPath, "utf8") : fs.statSync(sockPath).ino; } catch { return null; } };

function startSocket(email, browser) {
  if (server) return;
  sockPath = marker(makeId(email, browser));
  try { fs.unlinkSync(sockPath); } catch {}
  const pipe = WIN ? `\\\\.\\pipe\\pilot-${crypto.randomBytes(16).toString("hex")}` : null;
  server = net.createServer((sock) => {
    sock.setEncoding("utf8"); // multi-byte (Arabic) characters split across chunks
    let buf = "";
    sock.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        let req;
        try { req = JSON.parse(line); } catch { continue; }
        if (!req || typeof req !== "object") continue;
        const id = nextId++;
        const msg = { type: "call", id, cmd: String(req.cmd), args: req.args || {} };
        // Chrome takes at most 1 MB per message and drops the whole connection on a bigger one.
        if (Buffer.byteLength(JSON.stringify(msg)) > 1024 * 1024) {
          sock.write(JSON.stringify({ id: req.id, ok: false, error: "that is over Chrome's 1 MB limit for one call: send it in smaller parts" }) + "\n");
          continue;
        }
        pending.set(id, { sock, clientId: req.id });
        send(msg);
      }
    });
    sock.on("error", () => {});
  });
  server.on("error", (e) => log("socket error", e.message));
  server.listen(pipe || sockPath, () => {
    if (pipe) fs.writeFileSync(sockPath, pipe, { mode: 0o600 });
    else fs.chmodSync(sockPath, 0o600);
    mine = fingerprint();
    log("listening", sockPath);
  });
}

function cleanup() {
  try { if (sockPath && mine && fingerprint() === mine) fs.unlinkSync(sockPath); } catch {}
  process.exit(0);
}

// ---- read native messages from Chrome ----
let inBuf = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  inBuf = Buffer.concat([inBuf, chunk]);
  while (inBuf.length >= 4) {
    const len = inBuf.readUInt32LE(0);
    if (inBuf.length < 4 + len) break;
    const msg = JSON.parse(inBuf.slice(4, 4 + len).toString());
    inBuf = inBuf.slice(4 + len);
    if (msg.type === "hello") {
      // Some browsers also read Google Chrome's registration (Brave, Vivaldi): what the extension sees wins.
      const browser = BROWSERS[msg.browser] ? msg.browser : BROWSERS[argBrowser] ? argBrowser : "chrome";
      log("hello from", msg.email, browser, "v" + msg.version);
      startSocket(msg.email, browser);
    } else if (msg.type === "result") {
      const p = pending.get(msg.id);
      if (!p) continue;
      pending.delete(msg.id);
      const out = { id: p.clientId, ok: msg.ok, result: msg.result, error: msg.error };
      try { p.sock.write(JSON.stringify(out) + "\n"); } catch {}
    }
  }
});
process.stdin.on("end", cleanup);
process.on("SIGTERM", cleanup);
process.on("SIGINT", cleanup);
log("started");
