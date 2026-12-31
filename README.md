<p align="center">
  <img src="docs/pilot-banner.svg" alt="Pilot — Claude Code, in your real browser" width="100%">
</p>

<p align="center">
  <a href="#install"><img alt="Platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-2f81f7?style=flat-square"></a>
  <img alt="Node.js 18 or newer" src="https://img.shields.io/badge/Node.js-18%2B-3c873a?style=flat-square&logo=node.js&logoColor=white">
  <img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-6e7781?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-8b5cf6?style=flat-square"></a>
</p>

Let Claude Code use your real browser. It opens pages, reads, clicks, types and takes screenshots, in its own minimized window, so your own tabs stay where they are.

It works in Google Chrome and other Chromium browsers on macOS, Windows and Linux, and in Firefox with some limits. Everything runs on your computer. Pilot has no account and no server of its own.

https://github.com/user-attachments/assets/721f29b1-5d27-4914-bdc7-1418f4610b52

## What's new in this build

This build brings Pilot to Windows and adds fixes found while testing it on a real Windows machine.

**Added**
- 🪟 **Windows installer (`install.cmd`)**: copies Pilot to `%USERPROFILE%\Pilot`, registers the native helper for every supported browser in the current user's registry, and adds each connected profile to Claude Code.
- 🔌 **Per-profile local bridge on Windows**: each browser profile gets its own named pipe (Unix sockets are still used on macOS and Linux), so several browsers or profiles can work at the same time without sharing tabs or logins.
- 🌐 **More browsers and profiles**: Chrome, Edge, Brave, Vivaldi, Opera and Chromium, plus Firefox with some limits. Each profile is registered under its own MCP name, like `pilot-sam`, `pilot-sam-work-com` or `pilot-sam-edge`.

**Fixed on Windows**
- 🔎 The installer finds `claude` on `PATH` itself, so it works when the user name or install path has spaces, accents, Arabic letters or `&`.
- ⌨️ Very long text (200,000 characters) no longer times out while typing into a minimized Chrome window; the extension and the MCP server now wait long enough for Chrome to finish.
- 📐 `resize_window` with `reset: true` keeps the 1280×860 viewport on small or high-DPI screens instead of leaving a cramped page behind.
- 🧪 The test lab runs on Windows too: non-ASCII home folders, ampersand paths and machines without symlink permission are handled.

Tested on Windows 11 with Chrome 159: all 8 test suites pass, 175/175 checks.

## Why another one

Claude has an official Chrome extension. If you use one Claude account and one Chrome profile, use that: it is easier to install and Anthropic maintains it.

Pilot is for you if you:

- switch between Claude accounts and don't want to sign in again inside Chrome each time
- use multiple accounts in Chrome, each in its own profile. Each profile gets its own connection, so Claude can't mix them up
- use Edge, Brave, Vivaldi, Opera or Firefox
- run several Claude sessions at once, each in its own tabs
- want to read and change the code

## Install

You need [Node.js](https://nodejs.org) 18 or newer, Claude Code, and one of Google Chrome, Microsoft Edge, Brave, Vivaldi, Opera, Chromium or Firefox.

### Windows

In Command Prompt or PowerShell:

```bat
git clone https://github.com/noahelhadedy/pilot-browser.git
pilot-browser\install.cmd
```

In PowerShell, start the second line with `.\` (`.\pilot-browser\install.cmd`). You can also download the repository as a ZIP and double-click `install.cmd`.

### macOS and Linux

```bash
git clone https://github.com/noahelhadedy/pilot-browser.git
bash pilot-browser/install.sh
```

The installer copies Pilot to `~/Pilot` (`%USERPROFILE%\Pilot` on Windows), sets it up for every supported browser it finds, and waits while you do the one step browsers only allow by hand.

In the browser profile Claude should use:

1. Open `chrome://extensions` (or `edge://extensions`, `brave://extensions`, and so on)
2. Turn on **Developer mode**
3. Click **Load unpacked** and choose `~/Pilot/extension` (`%USERPROFILE%\Pilot\extension` on Windows)

For Firefox instead:

1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on** and choose `~/Pilot/extension-firefox/manifest.json`

Firefox forgets it when it closes, so that step is needed again after every restart.

The installer then adds every connected browser profile to Claude Code by itself. Open a new session and say "open example.com with Pilot".

Keep **Developer mode** on. Chromium browsers turn Pilot off without it.

For another browser profile, load the extension there too and run the installer again. Each profile gets its own name in Claude Code, like `pilot-sam` for sam@gmail.com, `pilot-sam-work-com` for sam@work.com and `pilot-sam-edge` when it is signed in to Edge. Keep the `Pilot` folder: the browser runs the extension from it.

To update, run `git pull` in the folder you cloned, then the installer again.

If the browser is closed, Pilot opens it in the background when Claude needs it. This only works for profiles that are signed in to the browser. For the others, open the browser first.

Firefox has limits: its clicks and keys are made by script inside the page (most sites treat them as real, but a site can tell), and phone sizes and the `emulate` settings are available in Chromium browsers only.

## When a site needs you to sign in

Claude doesn't get your password. You do that part, and Pilot makes it quick:

1. A notification says "Claude needs you to sign in", with the site and why Claude is there
2. Click it and that page comes up in front of you. The browser can fill in your saved password as usual
3. Once you are in, the window goes back down and Claude carries on by itself

It works the same way for one-time codes. The first time, the system may ask you to allow notifications from Chrome. Say yes, or you won't see them.

## What it can do

**Works next to you**

- Claude has its own minimized window. Links that open a new tab open in the background too
- Claude can work in several tabs, and in several browser profiles, at the same time
- Several Claude sessions can share a profile too, and each one knows which tabs it opened
- Ask Claude to work on a tab you already have open, and Pilot moves it to Claude's window
- It cleans up. Claude's empty window closes after 2 idle minutes and its leftover pages after 30

**Uses the page**

- Finds things by what they are, like "search bar" or "second product title", in English or Arabic
- Clicks, types, scrolls, drags, fills whole forms, answers alerts
- Uploads files or drops them on the page, and waits for downloads to finish
- Works inside iframes too

**Captures**

- Screenshots of the screen, the full page or one element
- PDF of any page
- A GIF of what Claude did, with the clicks marked

**Tests your site**

- iPhone, Android and iPad sizes, with real touch
- Dark mode, reduced motion, print view
- Slow or offline network, time zone, language, and location on sites you have allowed to see it
- Console errors and network requests, with headers and bodies

**Saves time**

- Several steps in one call, and tabs that load in parallel
- Small scripts with loops and conditions for longer jobs

## Stay in control

Claude can use every site you are signed in to in that profile. If you want to limit it, make a separate browser profile for Claude.

- **Stop button.** Click Pilot in the toolbar and Claude stops at once. Click again to let it work.
- **Passwords.** Pilot doesn't type, paste or drop anything into password, one-time code and card fields, except on localhost, and hides what is in them from Claude.
- **Money.** A built-in list of banking, payment, crypto and trading sites is blocked, and so is any site with "bank" in its address. The list is not complete, so don't rely on it alone.
- **Secrets.** Tokens and keys are masked in what Claude reads, as far as Pilot can recognise them.
- **Pace.** On social, marketplace and search sites, actions are spaced out and capped at 30 a minute. Many of these sites restrict automation in their terms, so check before you use Pilot there.

Scripts that Claude writes for Pilot (`run_script`) get no access to your files or the network. That keeps normal scripts in their place, but it is not a hard security wall.

Claude's window stays minimized. A page that opens its own popup window, like "Sign in with Google", can still bring the browser to the front for a moment.

Any program running as your user could talk to Pilot's local connection (a Unix socket on macOS and Linux, a named pipe on Windows). Install it only on a computer you trust.

## How it works

<p align="center">
  <img src="docs/pilot-flow.svg" alt="Diagram: Claude Code -> mcp.mjs -> local socket or named pipe -> host.mjs -> browser extension -> your tab" width="100%">
</p>

`server` is the MCP server Claude talks to. `host` is a small helper that the browser starts. `extension` does the work in the page. There are no dependencies to install.

On Chromium browsers, Chrome shows a "started debugging this browser" bar while Claude works. It goes away about two minutes after the last action.

## Remove

1. Remove Pilot in the browser's extensions page
2. Run `claude mcp list`, then `claude mcp remove -s user <pilot name>` for each Pilot entry
3. Delete Pilot's files and its helper registration:
   - **Windows:** delete `%USERPROFILE%\Pilot` and `%LOCALAPPDATA%\Pilot`, then remove `com.pilot.bridge` from the registry for each browser that was set up, for example:
     ```bat
     reg delete "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.pilot.bridge" /f
     ```
     The same key under `HKCU\Software\Microsoft\Edge\NativeMessagingHosts`, `HKCU\Software\BraveSoftware\Brave-Browser\NativeMessagingHosts`, `HKCU\Software\Vivaldi\NativeMessagingHosts`, `HKCU\Software\Opera Software\NativeMessagingHosts` and `HKCU\Software\Mozilla\NativeMessagingHosts` holds the Edge, Brave, Vivaldi, Opera and Firefox helper.
   - **macOS:** delete `~/Pilot`, `~/.cache/pilot` and `~/Library/Application Support/<browser>/NativeMessagingHosts/com.pilot.bridge.json`
   - **Linux:** delete `~/Pilot`, `~/.cache/pilot` and `~/.config/<browser>/NativeMessagingHosts/com.pilot.bridge.json`

## License

[MIT](LICENSE). Made by [Noah Elhadedy](https://noahelhadedy.com). Not affiliated with Anthropic or Google.
