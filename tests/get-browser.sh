#!/bin/bash
# Installs a browser on a GitHub test machine (Chrome and Edge are already there) and says where it is.
set -euo pipefail
b="$1"; out() { echo "PILOT_EXE=$1" >> "${GITHUB_ENV:-/dev/stdout}"; echo "$b: $1"; }
case "$RUNNER_OS-$b" in
  macOS-chrome) out "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";;
  macOS-edge) out "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";;
  macOS-brave) brew install --cask brave-browser; out "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser";;
  macOS-vivaldi) brew install --cask vivaldi; out "/Applications/Vivaldi.app/Contents/MacOS/Vivaldi";;
  macOS-opera) brew install --cask opera; out "/Applications/Opera.app/Contents/MacOS/Opera";;
  macOS-firefox) brew install --cask firefox; out "/Applications/Firefox.app/Contents/MacOS/firefox";;
  Windows-chrome) out "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";;
  Windows-edge) out "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";;
  Windows-firefox) out "C:\\Program Files\\Mozilla Firefox\\firefox.exe";;
  Windows-*)
    choco install "$b" -y --no-progress || true
    p="$(powershell -NoProfile -Command "Get-ChildItem -Path 'C:\\Program Files','C:\\Program Files (x86)',\$env:LOCALAPPDATA -Recurse -Depth 6 -Filter '$b.exe' -ErrorAction SilentlyContinue | Sort-Object Length -Descending | Select-Object -First 1 -ExpandProperty FullName" | tr -d '\r')"
    [ -n "$p" ] || { echo "$b was not installed"; exit 1; }; out "$p";;
  Linux-chrome) out "$(command -v google-chrome)";;
  Linux-edge) out "$(command -v microsoft-edge)";;
  Linux-chromium) out "$(command -v chromium || command -v chromium-browser)";;
  Linux-firefox) out "$(command -v firefox)";;
  Linux-brave) curl -fsS https://dl.brave.com/install.sh | sh; out "$(command -v brave-browser)";;
  Linux-vivaldi)
    curl -fsS https://repo.vivaldi.com/archive/linux_signing_key.pub | sudo gpg --dearmor -o /usr/share/keyrings/vivaldi.gpg
    echo "deb [signed-by=/usr/share/keyrings/vivaldi.gpg arch=amd64] https://repo.vivaldi.com/archive/deb/ stable main" | sudo tee /etc/apt/sources.list.d/vivaldi.list
    sudo apt-get update -qq; sudo apt-get install -y -qq vivaldi-stable; out "$(command -v vivaldi || command -v vivaldi-stable)";;
  Linux-opera)
    curl -fsS https://deb.opera.com/archive.key | sudo gpg --dearmor -o /usr/share/keyrings/opera.gpg
    echo "deb [signed-by=/usr/share/keyrings/opera.gpg] https://deb.opera.com/opera-stable/ stable non-free" | sudo tee /etc/apt/sources.list.d/opera.list
    sudo apt-get update -qq; echo "opera-stable opera-stable/add-deb-source boolean false" | sudo debconf-set-selections; sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq opera-stable; out "$(command -v opera)";;
esac
