#!/bin/bash
# Gets a throwaway GitHub Mac ready for the real Safari: the two settings and the permissions a user turns on by hand
# (install.sh --browser safari explains them). Never run it on your own Mac: it edits the system's permission list.
[ "$GITHUB_ACTIONS" = true ] || { echo "Only for GitHub's test machines."; exit 1; }
set -u
U="$HOME/Library/Application Support/com.apple.TCC/TCC.db"; Y="/Library/Application Support/com.apple.TCC/TCC.db"
# Whoever may already control System Events here may also control Safari.
sqlite3 "$U" "create temp table t as select * from access where service='kTCCServiceAppleEvents' and indirect_object_identifier='com.apple.systemevents'; update t set indirect_object_identifier='com.apple.Safari', indirect_object_code_identity=null; insert or replace into access select * from t;"
killall tccd 2>/dev/null; sudo killall tccd 2>/dev/null; sleep 1
for d in com.apple.Safari "$HOME/Library/Containers/com.apple.Safari/Data/Library/Preferences/com.apple.Safari"; do for k in AllowJavaScriptFromAppleEvents IncludeDevelopMenu ShowDevelopMenu; do defaults write "$d" $k -bool true; done; done
sudo safaridriver --enable
sudo security authorizationdb write com.apple.trust-settings.admin allow
echo "PILOT_LAB_MACHINE=1" >> "$GITHUB_ENV"
open -g -a Safari; sleep 5
osascript -e 'tell application "Safari" to make new document' -e 'delay 1' -e 'tell application "Safari" to do JavaScript "\"scripts work: \" + (1 + 1)" in current tab of window 1'
