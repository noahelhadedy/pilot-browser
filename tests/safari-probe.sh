U="$HOME/Library/Application Support/com.apple.TCC/TCC.db"; Y="/Library/Application Support/com.apple.TCC/TCC.db"; csrutil status
echo "== who may control apps (this test machine only)"; sqlite3 "$U" "select client,client_type,auth_value,auth_reason,indirect_object_identifier from access where service='kTCCServiceAppleEvents'" 2>&1 | head -12; sqlite3 "$U" ".schema access" | head -30
sqlite3 "$U" "create temp table t as select * from access where service='kTCCServiceAppleEvents' and indirect_object_identifier='com.apple.systemevents'; update t set indirect_object_identifier='com.apple.Safari', indirect_object_code_identity=null; insert or replace into access select * from t; select client,auth_value,indirect_object_identifier from access where indirect_object_identifier='com.apple.Safari';" 2>&1 | head; killall tccd 2>/dev/null; sleep 1
t() { perl -e 'alarm shift; exec @ARGV' "$@"; }
o() { local n="$1"; shift; local a=(); for l in "$@"; do a+=(-e "$l"); done; local s=$(python3 -c 'import time;print(time.time())'); local r; r=$(t 12 osascript "${a[@]}" 2>&1 | cut -c1-500); python3 -c "import time,sys;print('P %.2fs'%(time.time()-$s), sys.argv[1], '=>', sys.argv[2])" "$n" "$r"; }
sw_vers -productVersion; defaults read /Applications/Safari.app/Contents/Info CFBundleShortVersionString
mkdir -p /tmp/site; cat > /tmp/site/index.html <<'H'
<!doctype html><title>Lab</title><h1>Hello مرحبا</h1><button id=b onclick="this.dataset.n=+(this.dataset.n||0)+1">Add</button><input id=i><iframe id=f src="/in.html"></iframe><a id=n target=_blank href="/in.html">new</a>
H
echo '<title>Inner</title><p>inner text</p><input id=x>' > /tmp/site/in.html; (cd /tmp/site && python3 -m http.server 8123 >/dev/null 2>&1 &)
echo "== turn the setting on"; for d in com.apple.Safari "$HOME/Library/Containers/com.apple.Safari/Data/Library/Preferences/com.apple.Safari"; do for k in AllowJavaScriptFromAppleEvents IncludeDevelopMenu WebKitDeveloperExtrasEnabledPreferenceKey ShowDevelopMenu; do defaults write "$d" $k -bool true && echo "ok $k in $d"; done; done; sudo safaridriver --enable; echo "driver $?"
open -g -a Safari; sleep 5
o "windows of system" 'tell application "System Events" to get name of every window of (every process whose visible is true)'
o "name" 'tell application "Safari" to get name of every window'
o "make window" 'tell application "Safari"' 'make new document with properties {URL:"http://127.0.0.1:8123/"}' 'delay 2' 'get {id of window 1, URL of current tab of window 1, name of current tab of window 1}' 'end tell'
o "js" 'tell application "Safari" to do JavaScript "document.title+innerWidth" in current tab of window 1'
if ! osascript -e 'tell application "Safari" to do JavaScript "1" in current tab of window 1' >/dev/null 2>&1; then echo "== through the settings window"; o "prefs keys" 'tell application "System Events" to tell process "Safari" to get name of every menu bar item of menu bar 1'; defaults read com.apple.Safari 2>&1 | grep -iE "develop|apple ?event" ; osascript -e 'quit app "Safari"'; sleep 2; killall cfprefsd; open -g -a Safari http://127.0.0.1:8123/; sleep 5; o "js after restart" 'tell application "Safari" to do JavaScript "document.title" in current tab of window 1'; fi
o "minimize" 'tell application "Safari"' 'set miniaturized of window 1 to true' 'delay 1' 'get miniaturized of window 1' 'end tell'
o "js minimized" 'tell application "Safari" to do JavaScript "document.visibilityState+innerWidth+\"x\"+innerHeight" in current tab of window 1'
o "click" 'tell application "Safari" to do JavaScript "b.click();b.dataset.n" in current tab of window 1'
o "promise" 'tell application "Safari" to do JavaScript "window.__r=0;fetch(\"/in.html\").then(r=>r.text()).then(t=>window.__r=t.length);1" in current tab of window 1'; o "promise read" 'tell application "Safari" to do JavaScript "String(window.__r)" in current tab of window 1'
o "iframe" 'tell application "Safari" to do JavaScript "f.contentDocument.body.innerText" in current tab of window 1'
o "new tab in it" 'tell application "Safari"' 'tell window 1 to make new tab with properties {URL:"http://127.0.0.1:8123/in.html"}' 'delay 1' 'get {URL of every tab of window 1, miniaturized of window 1}' 'end tell'
o "js in tab 2" 'tell application "Safari" to do JavaScript "document.title+document.visibilityState" in tab 2 of window 1'
o "rename" 'tell application "Safari" to get {frontmost, count of windows}'
o "10 js calls" 'tell application "Safari"' 'repeat 10 times' 'do JavaScript "1+1" in tab 1 of window 1' 'end repeat' 'end tell'
o "close" 'tell application "Safari"' 'close tab 2 of window 1' 'get count of tabs of window 1' 'end tell'
o "long" 'tell application "Safari" to do JavaScript "String(\"م\".repeat(300000).length)" in tab 1 of window 1'
ID=$(osascript -e 'tell application "Safari" to get id of window 1'); screencapture -x -o -l "$ID" /tmp/w.png; echo "P capture minimized: $? $(ls -l /tmp/w.png 2>&1 | awk '{print $5}')"; osascript -e 'tell application "Safari" to set miniaturized of window 1 to false'; sleep 1; screencapture -x -o -l "$ID" /tmp/v.png; echo "P capture normal: $? $(ls -l /tmp/v.png 2>&1 | awk '{print $5}')"
sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "select service,client,auth_value from access" 2>&1 | grep -iE "applee|screen|access" | head -20; sqlite3 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "select service,client,indirect_object_identifier,auth_value from access" 2>&1 | grep -iE "applee" | head -20
xcodebuild -version | head -1; xcrun --find safari-web-extension-packager safari-web-extension-converter 2>&1 | tail -2
