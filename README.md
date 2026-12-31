<img src="extension/icons/128.png" width="72" alt="Pilot icon">

# Pilot

Let Claude Code use your real Chrome. It opens pages, reads, clicks, types and takes screenshots, in its own minimized window, so your own tabs stay where they are.

Everything runs on your Mac. Pilot has no account and no server of its own.

https://github.com/user-attachments/assets/721f29b1-5d27-4914-bdc7-1418f4610b52

## Why another one

Claude has an official Chrome extension. If you use one Claude account and one Chrome profile, use that: it is easier to install and Anthropic maintains it.

Pilot is for you if you:

- switch between Claude accounts and don't want to sign in again inside Chrome each time
- use multiple accounts in Chrome, each in its own profile. Each profile gets its own connection, so Claude can't mix them up
- run several Claude sessions at once, each in its own tabs
- want to read and change the code

## Install

You need a Mac, Google Chrome, [Node.js](https://nodejs.org) 18 or newer, and Claude Code.

```bash
git clone https://github.com/noahelhadedy/pilot-browser.git
bash pilot-browser/install.sh
```

The installer copies Pilot to `~/Pilot`, then waits while you do the one step Chrome only allows by hand:

1. Open `chrome://extensions` in the profile Claude should use
2. Turn on **Developer mode**
3. Click **Load unpacked** and choose `~/Pilot/extension`

It then adds Pilot to Claude Code by itself. Open a new session and say "open example.com with Pilot".

Keep **Developer mode** on. Chrome turns Pilot off without it.

For another Chrome profile, load the extension there too and run the installer again. Each profile gets its own name in Claude Code, like `pilot-sam` for sam@gmail.com and `pilot-sam-work-com` for sam@work.com. Keep the `~/Pilot` folder: Chrome runs the extension from it.

To update, run `git pull` in the folder you cloned, then the installer again.

If Chrome is closed, Pilot opens it in the background when Claude needs it. This only works for profiles that are signed in to Google. For the others, open Chrome first.

## When a site needs you to sign in

Claude doesn't get your password. You do that part, and Pilot makes it quick:

1. A Mac notification says "Claude needs you to sign in", with the site and why Claude is there
2. Click it and that page comes up in front of you. Chrome can fill in your saved password as usual
3. Once you are in, the window goes back down and Claude carries on by itself

It works the same way for one-time codes. The first time, macOS may ask you to allow notifications from Chrome. Say yes, or you won't see them.

## What it can do

**Works next to you**

- Claude has its own minimized window. Links that open a new tab open in the background too
- Claude can work in several tabs, and in several Chrome profiles, at the same time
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

Claude can use every site you are signed in to in that profile. If you want to limit it, make a separate Chrome profile for Claude.

- **Stop button.** Click Pilot in the toolbar and Claude stops at once. Click again to let it work.
- **Passwords.** Pilot doesn't type, paste or drop anything into password, one-time code and card fields, except on localhost, and hides what is in them from Claude.
- **Money.** A built-in list of banking, payment, crypto and trading sites is blocked, and so is any site with "bank" in its address. The list is not complete, so don't rely on it alone.
- **Secrets.** Tokens and keys are masked in what Claude reads, as far as Pilot can recognise them.
- **Pace.** On social, marketplace and search sites, actions are spaced out and capped at 30 a minute. Many of these sites restrict automation in their terms, so check before you use Pilot there.

Scripts that Claude writes for Pilot (`run_script`) get no access to your files or the network. That keeps normal scripts in their place, but it is not a hard security wall.

Claude's window stays minimized. A page that opens its own popup window, like "Sign in with Google", can still bring Chrome to the front for a moment.

Any program running under your Mac user could talk to Pilot's local socket. Install it only on a Mac you trust.

## How it works

```
Claude Code  ->  server/mcp.mjs  ->  local socket  ->  host/host.mjs  ->  extension  ->  your tab
```

`server` is the MCP server Claude talks to. `host` is a small helper that Chrome starts. `extension` does the work in the page. There are no dependencies to install.

Chrome shows a "started debugging this browser" bar while Claude works. It goes away about two minutes after the last action.

## Remove

1. Remove Pilot in `chrome://extensions`
2. Run `claude mcp list`, then `claude mcp remove -s user <pilot name>`
3. Delete `~/Pilot`, `~/.cache/pilot` and `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.pilot.bridge.json`

## License

[MIT](LICENSE). Made by [Noah Elhadedy](https://noahelhadedy.com). Not affiliated with Anthropic or Google.
