// Pilot: native messaging host. Chrome starts one per profile when the extension connects.
// stdin/stdout = Chrome native messaging (4-byte little-endian length + JSON). Never print anything else to stdout.
// It opens a Unix socket ~/.cache/pilot/<profile email>.sock (dir 0700, socket 0600) that
// server/mcp.mjs connects to. Socket lines are newline-delimited JSON: {id, cmd, args} -> {id, ok, result|error}.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const DIR = path.join(os.homedir(), ".cache", "pilot");
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
fs.chmodSync(DIR, 0o700);
const LOG = path.join(DIR, "host.log");
const log = (...a) => fs.appendFileSync(LOG, `${new Date().toISOString()} [${process.pid}] ${a.join(" ")}\n`);

let server = null;
let myIno = null; // inode of OUR socket file: a newer host may have replaced it by the time this one exits
let sockPath = null;
let nextId = 1;
const pending = new Map(); // host id -> {sock, clientId}

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([head, body]));
}

function safeName(s) {
  return String(s).replace(/[^A-Za-z0-9@._-]/g, "_").slice(0, 60);
}

function startSocket(email) {
  if (server) return;
  sockPath = path.join(DIR, safeName(email) + ".sock");
  try { fs.unlinkSync(sockPath); } catch {}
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
  server.listen(sockPath, () => {
    fs.chmodSync(sockPath, 0o600);
    try { myIno = fs.statSync(sockPath).ino; } catch {}
    log("listening", sockPath);
  });
}

function cleanup() {
  try { if (sockPath && myIno && fs.statSync(sockPath).ino === myIno) fs.unlinkSync(sockPath); } catch {}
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
      log("hello from", msg.email, "v" + msg.version);
      startSocket(msg.email);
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
