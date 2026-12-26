<p align="center">
  <img src="docs/logo.png" width="128" alt="Agent Map">
</p>

<h1 align="center">Agent Map</h1>

<p align="center">
  <em>You gave it one task. It called four agents. Here is where they went.</em>
</p>

<p align="center">
  <img src="https://img.shields.io/github/v/release/alsaif-dev/agent-map?color=111111&label=release&style=flat-square" alt="Latest release">
  <img src="https://img.shields.io/badge/Windows%20%7C%20macOS%20%7C%20Linux-111111?style=flat-square" alt="Windows, macOS and Linux">
  <img src="https://img.shields.io/badge/works%20with-Claude%20Code-111111?style=flat-square" alt="Works with Claude Code">
  <img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square" alt="MIT license">
</p>

<p align="center">
  <img src="docs/hero.png" width="880" alt="See what your agents are doing. The map: Claude on top, its agents below with their model, tokens, task and time, lines running to the ones at work, and the context and plan limits at the bottom.">
</p>

<p align="center">
  <img src="docs/demo.gif" width="880" alt="Agent Map while Claude Code fixes a checkout bug: agents start and work side by side, one stops until you approve what it asks, then the work is finished and reviewed.">
</p>

<p align="center">
  <strong>A small desktop app that shows Claude Code and its agents, live.</strong><br>
  <strong>Every session &middot; every agent &middot; your limits</strong><br>
  For your second monitor, or a corner of your only one.<br>
  It uses none of your Claude usage.<br>
  <sub>An unofficial project, not made or endorsed by Anthropic. The pictures show made-up sessions.</sub>
</p>

<p align="center">
  <strong>Download 1.3.1:</strong>
  <a href="https://github.com/alsaif-dev/agent-map/releases/download/v1.3.1/Agent.Map_1.3.1_x64-setup.exe">Windows</a> &middot;
  <a href="https://github.com/alsaif-dev/agent-map/releases/download/v1.3.1/Agent.Map_1.3.1_aarch64.dmg">Mac (Apple silicon)</a> &middot;
  <a href="https://github.com/alsaif-dev/agent-map/releases/download/v1.3.1/Agent.Map_1.3.1_x64.dmg">Mac (Intel)</a> &middot;
  <a href="https://github.com/alsaif-dev/agent-map/releases/download/v1.3.1/Agent.Map_1.3.1_amd64.AppImage">Linux</a> &middot;
  <a href="https://github.com/alsaif-dev/agent-map/releases/download/v1.3.1/Agent.Map_1.3.1_arm64-setup.exe">Windows on ARM</a><br>
  <a href="#install">How to install</a> &middot; <a href="https://github.com/alsaif-dev/agent-map/releases">All versions</a>
</p>

---

You ask Claude for one thing. It hands part of it to an agent, which calls another. One of them has been waiting for your OK for ten minutes, and nobody told you.

Agent Map puts them all on one screen, like a metro map.

## Keep it in view

- **On a second monitor:** leave the whole map open there while you work on the other one.
- **In a corner of your screen:** Claude is minimized and you are doing something else? Press **Mini view** and the window shrinks to what is at work, who needs you, and your limits. Press **Pin** and it stays over your other apps. Press **Needs me** there to see only what waits for you, longest wait first (restart Claude sessions that were already open to get exact wait times).

<p align="center">
  <img src="docs/mini.png" width="880" alt="The mini view: the session at work, its agents with their times, and the 5-hour and weekly limits.">
</p>

Drag the small window where you want it. It remembers its place, so next time it opens there.

<p align="center">
  <img src="docs/needs-me.png" width="880" alt="The mini view with Needs me pressed: an agent that wants to run a command, a session waiting for an answer and an agent that wants to edit a file, each with its project and how long it has waited.">
</p>

## The map

Claude is the main station. A line runs to an agent only while it is in use, and trains run on it while the agent works. Each box shows the agent's model and effort, its tokens, its share of the session's usage, and what it is doing right now.

At the bottom is Claude's context, what fills it and where it compacts, beside your 5-hour and weekly limits. Every open session has its own tab.

## Every agent, up close

<p align="center">
  <img src="docs/agent.png" width="880" alt="Click an agent: what it is for, the task it is on and for how long, what it is doing, how full its context is, and its finished tasks with what it reported back.">
</p>

Your own agents are read from `.claude/agents`, so a new one shows up by itself. Built-in and plugin agents appear once a session has offered them, and the settings let you pick which lists and which plugins' agents to show; a list left out still counts for usage, notifications and **Needs me**. Where the map would get too small to read, the plugin agents not used in the session fold into one row.

## Who used what

<p align="center">
  <img src="docs/usage.png" width="880" alt="Usage history: a bar for each day split between Claude and its agents, and a list with each agent's share and tokens.">
</p>

Is all that delegating worth it? The chart button shows how much of your usage the agents did. Shares go by Claude Code's own price estimate, and no amounts are shown.

It counts from the first time you open the app. If you close the app while a session goes on, that session's usage is added to the day you open it again. Sessions that start and end while it is closed are not counted.

## Notifications

They tell you when Claude or an agent needs you, when an agent finishes or fails, and when Claude is done. Each can be turned off. They come while the app is running, also when it is minimized.

## Themes

<p align="center">
  <img src="docs/themes.png" width="880" alt="Nine themes, some shown light and some dark: Catppuccin, Dracula, GitHub, Gruvbox, Nord, One, Rosé Pine, Solarized and Tokyo Night.">
</p>

They are on the settings' **Look** tab, beside the default look. Light or dark follows your system until you pick one.

## How it works

<p align="center">
  <img src="docs/how.png" width="880" alt="Claude Code works as usual. The plugin writes down the facts, in a file on your computer for each session. Agent Map reads it and draws the map.">
</p>

A small plugin inside Claude Code writes one file for each open session. The app reads those files twice a second and does all the rest. The plugin shares facts and nothing else.

## New in 1.3.1

- **Animations:** short ones as you move around the app. None where your computer is set to reduce motion.
- **Linux packages:** a copy from a package manager now leaves updates to it. The AppImage still updates itself.

New in 1.3.0:

- **Settings:** a page of their own in place of the map, in four tabs: Look, Agents, Notifications and App.
- **Lists:** pick which ones the map shows: your agents, those built into Claude, the others.

New in 1.2.0: **Needs me** in the mini view, only what waits for you, the longest wait first.

Have an older version? Open the settings and click **Check for updates**. Coming from before 1.2.0, then restart your open Claude sessions.

## Install

You need [Claude Code](https://claude.com/claude-code) with support for plugins that have hook modules (tested with 2.1.355), and one of these:

| System | File in the [latest release](https://github.com/alsaif-dev/agent-map/releases/latest) |
|--------|------|
| Windows 10 (1809 or later) or 11, 64-bit Intel or AMD | ends in `x64-setup.exe` |
| Windows 11 on ARM | ends in `arm64-setup.exe` |
| macOS 13 or later with its updates installed, Apple silicon | ends in `aarch64.dmg` |
| macOS 13 or later with its updates installed, Intel | ends in `x64.dmg` |
| Linux desktop, 64-bit Intel or AMD (glibc 2.35 or later, as in Ubuntu 22.04) | ends in `.AppImage` |

The Mac, Linux and ARM versions start with 1.1.0 and have had far less use than the one for Windows 11. If something is off, [report it](https://github.com/alsaif-dev/agent-map/issues/new?template=problem.yml). Only download Agent Map from this repository.

Then, on every system: press **Connect**, and restart any Claude sessions that are already open. The map fills itself.

### Windows

Run the installer. It needs no administrator rights. Windows may warn about an unknown publisher, because the installer has no Windows certificate. If you trust it, choose **More info**, then **Run anyway**.

### macOS

Open the `.dmg` and drag **Agent Map** to **Applications**. Open it from there: from anywhere else it cannot update itself or start at login.

Agent Map is **not notarized by Apple** (that needs a paid developer account), so the first start is stopped. If you trust it:

- macOS 15 or later: try to open it once, then go to **System Settings > Privacy & Security** and choose **Open Anyway**.
- macOS 13 or 14: right-click the app in Applications, choose **Open**, then **Open** again.
- If macOS says the app is damaged instead, run `xattr -cr "/Applications/Agent Map.app"` in Terminal and open it again.

### Linux

Put the `.AppImage` in a folder you can write to (it replaces itself when it updates), make it executable and run it:

```
chmod +x Agent.Map_*.AppImage
./Agent.Map_*.AppImage
```

It needs the `fusermount3` or `fusermount` command, which most desktops have; if it is missing, install the package `fuse3`. Notifications need a notification service, which most desktops have. On Wayland the system may ignore **Pin** and where the mini view is put. There, keep the mini view away from the bottom edge, so that it has room to grow.

### If the app cannot find `claude`

If it cannot find the `claude` command, or cannot check the connection, it says why and shows these two commands for you to run, with the right folder filled in (the installation folder's `claude` on Windows, `~/.agent-map/claude` on macOS and Linux):

```
claude plugin marketplace add "<folder shown by the app>"
```
```
claude plugin install session-panel@agent-map --scope user
```

### Update

Open the settings and click **Check for updates**. On Linux this works for the AppImage; a copy from a package manager is updated by that. On Windows, if you run a newer installer by hand instead and let it uninstall the old version first, connect again afterwards.

### Uninstall

- **Windows:** use **Installed apps**. This also disconnects the plugin that came with the app.
- **macOS and Linux:** nothing runs when you delete the app, so do this first: in the settings press **Disconnect** and turn off start at login. Then delete the app or the AppImage. If it is already gone, run `claude plugin uninstall session-panel@agent-map` and `claude plugin marketplace remove agent-map`.

Your data stays in `.agent-map` in your home folder until you delete that folder.

## Buttons

| Button | What it does |
|--------|--------------|
| Pin | Keeps the window over your other apps. |
| Mini view | Makes the window small: only what is at work, who needs you, and your limits. |
| Chart | Opens the usage history: today, 7 or 30 days, for all projects or one. |
| Gear | Opens the settings in place of the map, in four tabs: **Look** (light or dark, themes), **Agents** (the lists and plugins shown), **Notifications** and **App** (the connection, start at sign-in, updates and **Delete saved data**). **Map** or Escape goes back. |
| Any agent | Opens what it is for, its tasks and what it reported back. |

## FAQ

**Does it use up my Claude limits?**
No. Neither the app nor the plugin asks Claude anything.

**Does it send my data anywhere?**
No. It goes online only when you click **Check for updates** or start it with `--update`, and that tells GitHub nothing about your sessions. What is saved on your computer, and for how long, is in [PRIVACY.md](PRIVACY.md).

**Can it approve things or stop an agent?**
No. It watches, you decide.

**Why does an agent show no model?**
It has not run yet, and nothing says which model it would use.

**Why does it say "Some details can't be read"?**
Your Claude Code version may not be supported yet. The map shows what it can read. Update Claude Code, and if it stays, [report it](https://github.com/alsaif-dev/agent-map/issues/new?template=problem.yml).

**Why is a session missing?**
It was probably open before you pressed **Connect**. Restart it. A session also leaves the map when it closes, or a minute after it stops writing.

**Does it work with WSL?**
No. The Windows app does not see sessions that run inside WSL.

**Why a metro map?**
Everyone is underground, and you want to know which line is late.

## Build it yourself

How to build, test and release it is in [BUILDING.md](BUILDING.md).

## License

[MIT](LICENSE)
