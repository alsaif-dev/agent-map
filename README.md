<p align="center">
  <img src="docs/logo.png" width="128" alt="Agent Map">
</p>

<h1 align="center">Agent Map</h1>

<p align="center">
  <em>You gave it one task. It called four agents. Here is where they went.</em>
</p>

<p align="center">
  <img src="https://img.shields.io/github/v/release/alsaif-dev/agent-map?color=111111&label=release&style=flat-square" alt="Latest release">
  <img src="https://img.shields.io/badge/Windows-11-111111?style=flat-square" alt="Windows 11">
  <img src="https://img.shields.io/badge/works%20with-Claude%20Code-111111?style=flat-square" alt="Works with Claude Code">
  <img src="https://img.shields.io/badge/license-MIT-111111?style=flat-square" alt="MIT license">
</p>

<p align="center">
  <img src="docs/hero.png" width="880" alt="See what your agents are doing. The map: Claude on top, its agents below with their model, tokens, task and time, lines running to the ones at work, and the context and plan limits at the bottom.">
</p>

<p align="center">
  <strong>A small Windows app that shows Claude Code and its agents, live.</strong><br>
  <strong>Every session &middot; every agent &middot; your limits</strong><br>
  It uses none of your Claude usage.<br>
  <sub>An unofficial project, not made or endorsed by Anthropic. The pictures show made-up sessions.</sub>
</p>

<p align="center">
  <a href="https://github.com/alsaif-dev/agent-map/releases/latest"><strong>Download for Windows</strong></a> &middot; <a href="#install">How to install</a>
</p>

---

You ask Claude for one thing. It hands part of it to an agent, which calls another. One of them has been waiting for your OK for ten minutes, and nobody told you.

Agent Map puts them all on one screen, like a metro map.

## The map

Claude is the main station. A line runs to an agent only while it is in use, and trains run on it while the agent works. Each box shows the agent's model and effort, its tokens, its share of the session's usage, and what it is doing right now.

At the bottom is Claude's context, what fills it and where it compacts, beside your 5-hour and weekly limits. Every open session has its own tab.

## Every agent, up close

<p align="center">
  <img src="docs/agent.png" width="880" alt="Click an agent: what it is for, the task it is on and for how long, what it is doing, how full its context is, and its finished tasks with what it reported back.">
</p>

Your own agents are read from `.claude/agents`, so a new one shows up by itself. Built-in and plugin agents appear once a session has offered them, and the settings let you pick which plugins' agents to show.

## Who used what

<p align="center">
  <img src="docs/usage.png" width="880" alt="Usage history: a bar for each day split between Claude and its agents, and a list with each agent's share and tokens.">
</p>

Is all that delegating worth it? The chart button shows how much of your usage the agents did. Shares go by Claude Code's own price estimate, and no amounts are shown.

It counts from the first time you open the app. If you close the app while a session goes on, that session's usage is added to the day you open it again. Sessions that start and end while it is closed are not counted.

## Mini view and notifications

<p align="center">
  <img src="docs/mini.png" width="880" alt="The mini view: the session at work, its agents with their times, and the 5-hour and weekly limits.">
</p>

The button beside the pin makes the window small. Windows notifications tell you when Claude or an agent needs you, when an agent finishes or fails, and when Claude is done. Each can be turned off. They come while the app is running, also when it is minimized.

## Themes

<p align="center">
  <img src="docs/themes.png" width="880" alt="Nine themes, some shown light and some dark: Catppuccin, Dracula, GitHub, Gruvbox, Nord, One, Rosé Pine, Solarized and Tokyo Night.">
</p>

They are in the settings, beside the default look. Light or dark follows Windows until you pick one.

## How it works

<p align="center">
  <img src="docs/how.png" width="880" alt="Claude Code works as usual. The plugin writes down the facts, in a file on your PC for each session. Agent Map reads it and draws the map.">
</p>

A small plugin inside Claude Code writes one file for each open session. The app reads those files twice a second and does all the rest. The plugin shares facts and nothing else.

## Install

You need Windows 11 and [Claude Code](https://claude.com/claude-code) with support for plugins that have hook modules (tested with 2.1.355).

1. Download the file ending in `-setup.exe` from the [latest release](https://github.com/alsaif-dev/agent-map/releases/latest) and run it. It needs no administrator rights.
2. Open Agent Map and press **Connect**.
3. Restart any Claude sessions that are already open.

That was it. The map fills itself.

Windows may warn about an unknown publisher, because the installer has no Windows certificate. If you trust it, choose **More info**, then **Run anyway**. Only download Agent Map from this repository.

**If the app cannot find the `claude` command, or cannot check the connection**, it says why and shows these two commands for you to run, with the right folder filled in:

```
claude plugin marketplace add "<installation folder>\claude"
```
```
claude plugin install session-panel@agent-map --scope user
```

**To update**, open the settings and click **Check for updates**. If you run a newer installer by hand instead and let it uninstall the old version first, connect again afterwards.

**To uninstall**, use Windows' **Installed apps**. This also disconnects the plugin that came with the app. Your data stays in `%USERPROFILE%\.agent-map` until you delete that folder.

## Buttons

| Button | What it does |
|--------|--------------|
| Pin | Keeps the window over your other apps. |
| Mini view | Makes the window small: only what is at work, who needs you, and your limits. |
| Chart | Opens the usage history: today, 7 or 30 days, for all projects or one. |
| Gear | Opens the settings: light or dark, themes, plugin agents, notifications, the connection, **Start with Windows**, updates and **Delete saved data**. |
| Any agent | Opens what it is for, its tasks and what it reported back. |

## FAQ

**Does it use up my Claude limits?**
No. Neither the app nor the plugin asks Claude anything.

**Does it send my data anywhere?**
No. It goes online only when you click **Check for updates**, and that tells GitHub nothing about your sessions. What is saved on your PC, and for how long, is in [PRIVACY.md](PRIVACY.md).

**Can it approve things or stop an agent?**
No. It watches, you decide.

**Why does an agent show no model?**
It has not run yet, and nothing says which model it would use.

**Why does it say "Some details can't be read"?**
Your Claude Code version may not be supported yet. The map shows what it can read. Update Claude Code, and if it stays, [open an issue](https://github.com/alsaif-dev/agent-map/issues).

**Why is a session missing?**
It was probably open before you pressed **Connect**. Restart it. A session also leaves the map when it closes, or a minute after it stops writing.

**Does it work on Mac, Linux or WSL?**
Not yet, only with Claude Code on Windows. Mac and Linux versions are being worked on.

**Why a metro map?**
Everyone is underground, and you want to know which line is late.

## Build it yourself

How to build, test and release it is in [BUILDING.md](BUILDING.md).

## License

[MIT](LICENSE)
