#!/bin/bash
# Runs every suite in a real window and ends with one line per suite. RUN="tools safety" runs only those.
cd "$(dirname "$0")/.." || exit 1
export HEADED=1; bad=0; sum=""; wrap=""
if [ "$(uname)" = Linux ]; then
  sudo apt-get install -y -qq xvfb openbox dbus-x11 dunst gsettings-desktop-schemas >/dev/null 2>&1
  Xvfb :77 -screen 0 1600x1000x24 >/dev/null 2>&1 & export DISPLAY=:77; sleep 1; openbox >/dev/null 2>&1 &
  eval "$(dbus-launch --sh-syntax)"; dunst >/dev/null 2>&1 & sleep 1
fi
all="paths tools claims safety faults mobile signin save setup update wake"; [ "$PILOT_BROWSER" = firefox ] && all="paths tools safety faults signin setup update" # phones and the like: Chromium only
[ "$PILOT_BROWSER" = safari ] && all="tools safety faults signin" # the lab runs the installer each time
T=200; [ "$PILOT_BROWSER" = safari ] && T=360 # every step goes through macOS: slower
limit() { if command -v timeout >/dev/null; then timeout -k 5 $T "$@"; else perl -e "alarm $T; exec @ARGV" "$@"; fi; }
for s in ${RUN:-$all}; do
  echo "::group::$s"; limit node "tests/$s.mjs" 2>&1 | tee "/tmp/$s.out"; code=${PIPESTATUS[0]}; echo "::endgroup::"
  [ "$code" = 0 ] || { bad=1; grep -E "^FAIL|Error" "/tmp/$s.out" | cut -c1-600; }
  sum="$sum$(printf '%-8s %s' "$s" "$(tail -1 "/tmp/$s.out" | cut -c1-160)")\n"
done
printf "\nRESULT\n$sum"; exit $bad
