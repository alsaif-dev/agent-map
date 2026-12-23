# Agent Map

A small Windows window that shows what Claude Code and its agents are doing, live, across every
session on your PC.

Agent Map is an unofficial project. It is not made or endorsed by Anthropic.

<img src="docs/map.png" width="760" alt="The map: Claude on top, its agents below, plan limits at the bottom" />

The pictures show made-up sessions.

## What you need

- Windows 11. (The app uses Microsoft's WebView2, which Windows 11 has.)
- [Claude Code](https://claude.com/claude-code) with support for plugins that have hook modules.
  Tested with 2.1.351.

## Install

Download the installer (the file ending in `-setup.exe`) from the
[latest release](https://github.com/alsaif-dev/agent-map/releases/latest) and run it. It installs for
you alone, without administrator rights, and adds a Start menu entry.

The installer is not signed, so Windows may warn that it does not know the publisher. If you trust
where you got it, choose **More info**, then **Run anyway**.

To update, open the settings and click **Check for updates**, or run the newer installer. If you let
the installer uninstall the old version first, it also disconnects Claude Code and turns off "Start
with Windows": connect and tick it again afterwards.

## Connect

Agent Map hears from Claude Code through a small plugin, `session-panel`, that comes with it. Open
Agent Map and press **Connect**, on the empty window or in the settings (the gear). Then restart any
Claude sessions that are already open.

The settings show whether it is connected, and have **Disconnect**. If the plugin is connected from
another folder, such as a copy of this repository, they offer to use the app's own copy instead.
Nothing about your Claude Code setup changes without a click.

If the app cannot find the `claude` command, it shows these two commands for you to run, with the
right folder filled in:

    claude plugin marketplace add "<installation folder>\claude"
    claude plugin install session-panel@agent-map --scope user

`claude plugin disable session-panel@agent-map` turns the plugin off.

## What you see

- Each open session has a tab with its project folder's name. With no folder it has the session's name
  from the Claude desktop app.
- Claude is the main station, and each group of agents has its color. A line runs to an agent only
  while it is in use, and trains run on it while it works. Click an agent for what it is for, its
  finished tasks and what it handed back.
- Claude's and each agent's state is what it is doing at that moment: working, thinking, waiting for
  its agents, or waiting for you.
- The percentage beside a name is its part of the session's usage, by Claude Code's own price
  estimate. Tokens are counted as Claude Code shows them.
- At the bottom is the context, as in the desktop app: what fills it, and where it compacts by itself.
  Beside it are your plan's limits, the 5-hour one counting down to its reset.
- The map sizes itself to the window. The pin keeps it over other apps.
- An agent's model and effort are those it runs on, else those its file in `.claude/agents` sets, else
  the last ones seen. A built-in agent that has not run yet shows none.
- Your agents are listed from their files in `.claude/agents`, so a new one shows up by itself, and a
  deleted one goes. Built-in and plugin agents are the ones a session has offered.
- A session leaves the list when it closes, or a minute after it stops writing.

The settings also have light or dark (which follows Windows until you pick one), color themes, and
**Start with Windows**.

<img src="docs/themes.png" width="760" alt="The themes, in the settings" />

## Mini view

The button beside the pin makes the window small: the sessions with something going on, their agents
at work, anything that needs you, and your limits.

<img src="docs/mini.png" width="320" alt="The mini view" />

## Notifications

Windows notifications when Claude or an agent needs you, when an agent finishes or fails, and when
Claude is done. Each can be turned off in the settings. They come only while Agent Map is running, also
when it is minimized.

## Usage history

The chart button shows how much of your usage the agents did: today, 7 or 30 days, for all projects or
one. Shares are by estimated price; no amounts are shown. Usage is counted from when you first open
this version, while Agent Map is open, and the usage of a session it had not seen before is only
partly known.

<img src="docs/history.png" width="424" alt="Usage history: a bar for each day and a list by agent" />

## Privacy

Agent Map goes to the network only when you click **Check for updates** in the settings, and
**Update and restart** after it. Both ask GitHub for a file of this project's latest release. The
request carries what any web request does (your IP address) and the name and version of the updater
library; nothing about you, your sessions or your usage. A proxy set in Windows is used.

It also runs your `claude` command to see and change the connection (when you open the settings, or
when no session is open), and that command behaves as Claude Code does.

**What is saved, in `%USERPROFILE%\.agent-map`:**

- `sessions\<session id>.json`, one for each open session, written by the plugin. It holds:
  - the first 160 characters of your latest prompt;
  - agents' names and descriptions, and their task titles;
  - for calls now running or waiting for approval: the path of a file being read or edited, or the
    description Claude gave a command or an agent. Not the command itself, nor any file's contents;
  - up to 1500 characters of what each agent reported back;
  - the project folder's path, the model, and usage, context and limit numbers.
- `history.json`: for each day, project name, agent name and numbers, and the ids of recent sessions
  and agent runs with their last totals (those for 30 days). No prompts, task titles or paths. A project without a folder
  is recorded under its session's name, which may echo what you first asked.

The app also reads your agent files in `.claude\agents` (yours and the project's) and, for a session
with no project folder, its name from the transcript in `.claude\projects`. Its own settings, window
places and the list of agents are kept by WebView2 in `%LOCALAPPDATA%\local.agent-map`.

**When it is removed:** a session's file goes when the session closes; one left behind by a crash is
removed by the app after a day. History is kept for 366 days. A history file that could not be read is
set aside as `history.damaged*.json`, and stays until you delete it.

**To delete it:** settings, **Delete saved data** removes the history and the session files. Open
sessions write theirs again within seconds. Or delete the `.agent-map` folder yourself.

## Uninstall

Use Windows' **Installed apps**. This disconnects the plugin if Claude Code reads it from the
installed app, and removes the "Start with Windows" entry. It leaves `%USERPROFILE%\.agent-map`;
delete that folder to remove your data. The uninstaller's "delete the application data" box removes
the app's settings.

## Build from source

With Rust installed:

    cargo build --release --manifest-path src-tauri/Cargo.toml

Then open `src-tauri\target\release\agent-map.exe`. A build without `--release` opens a terminal beside
the window, for errors.

For the installer:

    cargo install tauri-cli --version ^2
    cd src-tauri
    cargo tauri build

It lands in `src-tauri\target\release\bundle\nsis`.

To have Claude Code read the plugin from your copy of this repository, so that changes to `mod` count
at the next session:

    claude plugin marketplace add <path to this folder>
    claude plugin install session-panel@agent-map --scope user

## Releasing

**Once:** make the signing key, outside the repository, and give it a password.

```
cargo tauri signer generate -w <path outside the repository>\agent-map.key
```

Keep the key and its password, and back both up: installed copies take updates signed with this key
and no other. Put the contents of `agent-map.key.pub` into `plugins.updater.pubkey` in
`src-tauri/tauri.conf.json` and commit it. A copy built before that says it cannot install updates,
so it has to be replaced by hand once.

**Each release:**

1. Raise `version` in `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and commit both with
   `Cargo.lock`.
2. In PowerShell, in `src-tauri`, run this line alone and type the key's password when asked. Never type
   the password as part of a command: PowerShell saves commands to a history file, as plain text.

   ```
   $secure = Read-Host 'Password of the signing key' -AsSecureString
   ```

   Then build, and clear the variables:

   ```
   $env:TAURI_SIGNING_PRIVATE_KEY = '<path>\agent-map.key'
   $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (New-Object System.Net.NetworkCredential('', $secure)).Password
   cargo tauri build --config tauri.release.conf.json
   node ..\scripts\latest-json.mjs
   Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD
   Remove-Variable secure
   ```

3. On GitHub, publish a release tagged `v<version>` with the installer and `latest.json` from
   `src-tauri\target\release\bundle\nsis`. Do not mark it a pre-release: the app asks for the latest.

A normal `cargo tauri build` needs no key.

## How it works

The plugin (`mod`) writes one file a session to `~/.agent-map/sessions`. The app reads that folder
twice a second and does all the rest (`ui`, `src-tauri`). The plugin shares facts and nothing else.
Neither uses any of your Claude usage.

## Tests

    cargo test --manifest-path src-tauri/Cargo.toml
    node --test ui/*.test.js
    claude plugin test mod

## License

[MIT](LICENSE)
