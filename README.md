<img src="extension/icons/128.png" width="72" alt="Pilot icon">

# Pilot

Let Claude Code use your real Chrome. It opens pages, reads, clicks, types and takes screenshots, in its own minimized window, so your own tabs stay where they are.

Everything runs on your Mac. Pilot has no account and no server of its own.

## Why another one

Claude has an official Chrome extension. If you use one Claude account and one Chrome profile, use that: it is easier to install and Anthropic maintains it.

Pilot is for you if you:

- switch between Claude accounts and don't want to sign in again inside Chrome each time
- keep work, clients and personal life in separate Chrome profiles. Each profile gets its own connection, so Claude can't mix them up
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

## What it can do

| | |
|---|---|
| Read | page text, page structure, find an element by describing it, console, network requests |
| Act | click, type, scroll, drag, fill forms, upload files, answer dialogs |
| Capture | screenshots, full page or one element, PDF, GIF recording |
| Test | phone and tablet sizes, dark mode, slow or offline network, location, time zone, language |
| Automate | several steps in one call, small scripts, tabs in parallel |

## Stay in control

Claude can use every site you are signed in to in that profile. If you want to limit it, make a separate Chrome profile for Claude.

- **Stop button.** Click Pilot in the toolbar and Claude stops at once. Click again to let it work.
- **Passwords.** Pilot doesn't type, paste or drop anything into password, one-time code and card fields, except on localhost, and hides what is in them from Claude. When a site needs a sign-in, Pilot sends you a notification and waits.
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
