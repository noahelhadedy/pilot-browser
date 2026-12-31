#!/bin/bash
# Pilot installer (macOS + Google Chrome + Claude Code). Safe to run again, e.g. to add another Chrome profile.
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
APP="$HOME/Pilot"
SOCKS="$HOME/.cache/pilot"
HOSTS="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

[ "$(uname)" = Darwin ] || { echo "Pilot works on macOS only."; exit 1; }
NODE="$(command -v node || true)"
[ -n "$NODE" ] || { echo "Node.js is missing. Install it from https://nodejs.org (LTS), then run this again."; exit 1; }
[ "$("$NODE" -p 'process.versions.node.split(".")[0]')" -ge 18 ] || { echo "Node.js 18 or newer is needed (you have $("$NODE" -v))."; exit 1; }

# 1. Copy to a fixed place, so the downloaded folder can be deleted.
if [ "$SRC" != "$APP" ]; then
  mkdir -p "$APP"
  cp -R "$SRC/extension" "$SRC/host" "$SRC/server" "$SRC/install.sh" "$SRC/README.md" "$SRC/LICENSE" "$APP/"
fi

# 2. Let Chrome start Pilot's local helper. Chrome has a bare PATH, so node goes in with its full path.
# node.sh finds another Node if this one is removed later (an nvm or Homebrew update).
cat > "$APP/node.sh" <<SH
#!/bin/bash
for n in "$NODE" /opt/homebrew/bin/node /usr/local/bin/node "\$HOME"/.nvm/versions/node/*/bin/node "\$HOME"/.volta/bin/node; do
  [ -x "\$n" ] && exec "\$n" "\$@"
done
echo "Pilot: Node.js was not found. Install it from https://nodejs.org" >&2
exit 1
SH
cat > "$APP/host/run-host.sh" <<SH
#!/bin/bash
exec "$APP/node.sh" "$APP/host/host.mjs" "\$@"
SH
chmod +x "$APP/node.sh" "$APP/host/run-host.sh"
mkdir -p "$HOSTS"
cat > "$HOSTS/com.pilot.bridge.json" <<JSON
{
  "name": "com.pilot.bridge",
  "description": "Pilot native host",
  "path": "$APP/host/run-host.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://ahijcnbnolfglalpekapnnjnbefkplfk/"]
}
JSON

# 3. The one step Chrome only allows by hand.
cat <<TXT

Pilot is copied to $APP

Now in Chrome, in the profile Claude should use:
  1. Open chrome://extensions
  2. Turn on "Developer mode" (top right)
  3. Click "Load unpacked" and choose: $APP/extension

Waiting for the extension (up to 10 minutes)...
TXT

live() { "$NODE" -e 'const s=require("net").createConnection(process.argv[1]);s.on("connect",()=>process.exit(0));s.on("error",()=>process.exit(1))' "$1" 2>/dev/null; }
FOUND=()
for _ in $(seq 1 300); do
  for s in "$SOCKS"/*.sock; do
    if [ -S "$s" ] && live "$s"; then FOUND+=("$(basename "$s" .sock)"); fi
  done
  [ ${#FOUND[@]} -gt 0 ] && break
  sleep 2
done
[ ${#FOUND[@]} -gt 0 ] || { echo "The extension did not connect. Check it is loaded and enabled, then run this again."; exit 1; }

# 4. Tell Claude Code about every connected profile.
for id in "${FOUND[@]}"; do
  # sam@gmail.com is pilot-sam, sam@work.com is pilot-sam-work-com: two profiles never share a name.
  # Claude allows 64 characters for a tool's full name, so this part stays under 37.
  old="pilot-$(echo "${id%%@*}" | tr -c 'A-Za-z0-9\n' '-')"
  name="pilot-$(echo "${id%@gmail.com}" | tr -c 'A-Za-z0-9\n' '-')"
  if [ ${#name} -gt 36 ]; then name="${name:0:30}-$(echo "$id" | shasum | cut -c1-5)"; fi
  if command -v claude >/dev/null; then
    claude mcp remove -s user "$name" >/dev/null 2>&1 || true
    if [ "$old" != "$name" ] && claude mcp get "$old" 2>/dev/null | grep -qF -- "--email $id"; then claude mcp remove -s user "$old" >/dev/null 2>&1 || true; fi
    claude mcp add -s user "$name" -- "$APP/node.sh" "$APP/server/mcp.mjs" --email "$id" >/dev/null
    echo "Added to Claude Code: $name ($id)"
  else
    echo "The claude command was not found. Once Claude Code is installed, run:"
    echo "  claude mcp add -s user $name -- \"$APP/node.sh\" \"$APP/server/mcp.mjs\" --email \"$id\""
  fi
done
echo
echo "Done. Open a NEW Claude Code session and say: open example.com with Pilot"
