<img src="extension/icons/128.png" width="72" alt="Pilot icon">

# Pilot

Let Claude Code use your real browser. It opens pages, reads, clicks, types and takes screenshots, in its own minimized window, so your own tabs stay where they are.

It works on macOS, Windows and Linux, in Chrome and the browsers built on it, and in Firefox and Safari with some limits. [What works where](#what-works-where).

Everything runs on your computer. Pilot has no account and no server of its own. The only thing it asks the internet for is [whether there is a new version](#update), and you can turn that off.

https://github.com/user-attachments/assets/721f29b1-5d27-4914-bdc7-1418f4610b52

## Why another one

Claude has an official Chrome extension. If you use one Claude account and one browser profile, use that: it is easier to install and Anthropic maintains it.

Pilot is for you if you:

- switch between Claude accounts and don't want to sign in again inside Chrome each time
- use multiple accounts in Chrome, each in its own profile, or more than one browser. Each profile gets its own connection, so Claude can't mix them up
- run several Claude sessions at once, each in its own tabs
- want to read and change the code

## Install

You need [Node.js](https://nodejs.org) 18 or newer, Claude Code, and one of the browsers [below](#what-works-where).

macOS and Linux:

```bash
git clone https://github.com/noahelhadedy/pilot-browser.git
bash pilot-browser/install.sh
```

Windows:

```bat
git clone https://github.com/noahelhadedy/pilot-browser.git
pilot-browser\install.cmd
```

The installer copies Pilot to a `Pilot` folder in your home folder, sets it up for every browser it finds, then waits while you do the one step browsers only allow by hand:

1. Open `chrome://extensions` in the profile Claude should use
2. Turn on **Developer mode**
3. Click **Load unpacked** and choose the `extension` folder inside `Pilot`

It then adds Pilot to Claude Code by itself. Open a new session and say "open example.com with Pilot".

Keep **Developer mode** on. The browser turns Pilot off without it.

**Brave and Vivaldi** ask where to save every file, and Claude can't answer that window. In Brave, turn off "Ask where to save each file before downloading" in `brave://settings/downloads`. In Vivaldi, turn on "Save Files to Default Location Without Asking" in Settings, Downloads.

**Firefox** has its own step. Open `about:debugging#/runtime/this-firefox`, click **Load Temporary Add-on** and choose `manifest.json` inside `Pilot/extension-firefox`. Firefox forgets it when it closes, so you do this again after each restart.

**Safari** (Mac only) has no extension to load. Run the installer with `--browser safari`:

```bash
bash pilot-browser/install.sh --browser safari
```

It shows you the two settings to turn on in Safari and the questions macOS will ask, then waits until Safari answers.

For another profile or browser, load the extension there too and run the installer again. Each one gets its own name in Claude Code, like `pilot-sam` for sam@gmail.com in Chrome, `pilot-sam-work-com` for sam@work.com and `pilot-sam-edge` for Edge. Keep the `Pilot` folder: the browser runs the extension from it.

If the browser is closed, Pilot opens it in the background when Claude needs it. With several profiles in one browser, this only works for those signed in to the browser. For the others, and for Firefox, open it first.

### Update

macOS and Linux:

```bash
bash ~/Pilot/install.sh --update
```

Windows:

```bat
cmd /c "cd /d %USERPROFILE%\Pilot && install.cmd --update"
```

It gets the newest release from GitHub and replaces the files in your `Pilot` folder. Your profiles stay set up. Then open a new Claude Code session. In Firefox, load the add-on again if it is not working after the update.

You don't have to keep an eye on it. Once a day, while Claude uses Pilot, it asks GitHub for the number of the newest release, and Claude tells you once when there is a new one. Nothing about you or your browsing goes along. To turn this off, put an empty file called `no-update-check` in the `Pilot` folder.

If you have 1.1.0 or older, the command isn't there yet: run `git pull` in the folder you cloned, then the installer, one last time.

## What works where

Every push runs Pilot's tests in the real browsers, on real macOS, Windows and Linux machines. A tick means all the tests for that browser passed there. On Linux they run on X11. On Wayland, which Ubuntu uses by default, we ran the main tests by hand on GNOME: Chrome and Vivaldi passed. In Firefox the tools passed, but Claude's window may stay open instead of minimized, and the sign-in test failed.

| | macOS | Windows | Linux |
|---|---|---|---|
| <picture><img src="docs/browsers/chrome.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Chrome | ✓ | ✓ | ✓ |
| <picture><img src="docs/browsers/edge.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Edge | ✓ | ✓ | ✓ |
| <picture><img src="docs/browsers/brave.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Brave | ✓ | ✓ | ✓ |
| <picture><img src="docs/browsers/opera.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Opera | ✓ | ✓ | ✓ |
| <picture><img src="docs/browsers/vivaldi.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Vivaldi | ✓ | ✓ | ✓ |
| <picture><img src="docs/browsers/chromium.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Chromium | not tested | not tested | ✓ |
| <picture><img src="docs/browsers/firefox.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Firefox, [with limits](#firefox-and-safari) | ✓ | ✓ | ✓ |
| <picture><img src="docs/browsers/safari.png" width="16" height="16" align="absmiddle" alt=""></picture>&nbsp;&#8239;Safari, [with more limits](#firefox-and-safari) | ✓ | | |

Arc, Dia (macOS only) and Comet should work too, but nobody has tested them. If the installer doesn't find yours, add `--browser arc`, `--browser dia` or `--browser comet`. Browsers installed with Flatpak are not tested either.

**The window.** On macOS Claude's window stays minimized. On Windows and Linux it can come up for a moment when Claude clicks or takes a screenshot, and on Linux it may take the keyboard while it does.

**Vivaldi** doesn't draw a minimized window, so there Claude's window stays open while it works and goes down about 15 seconds after the last action. On a Mac it can come to the front when Claude starts. On a Mac it also closed a question from a page by itself, twice in several hundred tries. Pilot tells Claude when that happens, so it can do the step again.

### Firefox and Safari

**In Firefox** some things are different, because it gives extensions less control:

- Clicks and typing are made by the page's own code, not by a real mouse. Most sites don't notice, some ignore them, and menus that open on hover may stay closed
- There are no phone sizes, dark mode, time zone, language, location or slow network
- A PDF is a picture of the page, so its text can't be selected
- Bodies in network requests are kept for fetch and XHR only

**In Safari** Pilot has less to work with. Apple only allows extensions that come through its developer program, so Pilot uses what macOS offers for controlling apps. Everything said about Firefox above applies, and:

- Frames from another site, like an embedded payment form or video, are closed to Claude
- Alerts and questions from a page are answered at once, with Cancel, unless Claude said its answer before
- Claude can't take over a tab you have open, wait for downloads or record a GIF
- There is no Stop button in the toolbar. To stop Claude, stop it in Claude Code
- For screenshots, the app you run Claude Code in needs the Screen Recording permission. Without it the rest still works
- "Allow JavaScript from Apple Events" lets any app you have allowed to control Safari work in its pages, not only Pilot

## When a site needs you to sign in

Claude doesn't get your password. You do that part, and Pilot makes it quick:

1. A notification says "Claude needs you to sign in", with the site and why Claude is there
2. Click it and that page comes up in front of you. The browser can fill in your saved password as usual
3. Once you are in, the window goes back down and Claude carries on by itself

It works the same way for one-time codes. The first time, your system may ask you to allow notifications from the browser. Say yes, or you won't see them.

## What it can do

**Works next to you**

- Claude has its own minimized window. Links that open a new tab open in the background too
- Claude can work in several tabs, and in several profiles and browsers, at the same time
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
- Slow or offline network, language, and location on sites you have allowed to see it. Some versions of Chrome, and of browsers built on it, don't let an extension change the time zone or the language of dates and numbers: Pilot tells Claude when that is the case
- Console errors and network requests, with headers and bodies

**Saves time**

- Several steps in one call, and tabs that load in parallel
- Small scripts with loops and conditions for longer jobs

## Stay in control

Claude can use every site you are signed in to in that profile. If you want to limit it, make a separate browser profile for Claude.

- **Stop button.** Click Pilot in the toolbar and Claude stops at once. Click again to let it work. Safari doesn't have it.
- **Passwords.** Pilot doesn't type, paste or drop anything into password, one-time code and card fields, except on localhost, and hides what is in them from Claude.
- **Money.** A built-in list of banking, payment, crypto and trading sites is blocked, and so is any site with "bank" in its address. The list is not complete, so don't rely on it alone.
- **Secrets.** Tokens and keys are masked in what Claude reads, as far as Pilot can recognise them.
- **Pace.** On social, marketplace and search sites, actions are spaced out and capped at 30 a minute. Many of these sites restrict automation in their terms, so check before you use Pilot there.

Scripts that Claude writes for Pilot (`run_script`) get no access to your files or the network. That keeps normal scripts in their place, but it is not a hard security wall.

A page that opens its own popup window, like "Sign in with Google", can bring the browser to the front for a moment.

Any program running under your user could talk to Pilot's local connection. Install it only on a computer you trust.

## How it works

```
Claude Code  ->  server/mcp.mjs  ->  local connection  ->  host/host.mjs  ->  extension  ->  your tab
```

In Safari, `safari/safari.mjs` takes the place of the helper and the extension.

`server` is the MCP server Claude talks to. `host` is a small helper that the browser starts. `extension` does the work in the page. There are no dependencies to install.

Chrome and the browsers built on it show a "started debugging this browser" bar while Claude works. It goes away about two minutes after the last action.

## Remove

1. Remove Pilot in `chrome://extensions`, or in `about:addons` in Firefox. In Safari, turn off "Allow JavaScript from Apple Events" in Settings, Developer
2. Run `claude mcp list`, then `claude mcp remove -s user <pilot name>`
3. Delete the `Pilot` folder in your home folder
4. Delete what is left:
   - macOS and Linux: `~/.cache/pilot`, and `com.pilot.bridge.json` in the browser's `NativeMessagingHosts` folder. For Chrome that is in `~/Library/Application Support/Google/Chrome` on a Mac and `~/.config/google-chrome` on Linux. For Firefox on Linux it is `~/.mozilla/native-messaging-hosts`
   - Windows: `%LOCALAPPDATA%\Pilot`, and the `com.pilot.bridge` key under `HKEY_CURRENT_USER\Software\Google\Chrome\NativeMessagingHosts` (or the same place for your browser)

## License

[MIT](LICENSE). Made by [Noah Elhadedy](https://noahelhadedy.com). Not affiliated with Anthropic, Google or any browser maker.
