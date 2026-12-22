# Agent Map

A private desktop window that shows what Claude and its agents are doing, live, across every
session on this PC that runs the session-panel mod.

- The mod writes one file a session to `~/.agent-map/sessions/<session id>.json`.
- This app reads that folder twice a second and does all the rest: it uses no network, and takes
  away a file a crash left there after a day.
- Claude is the main station, and each section of agents has its color. A line runs to an agent only
  while it is in use, and trains run on it while it works. Click an agent for what it is for, its finished tasks and what it handed back.
- Claude's and each agent's state is what it is doing at that moment: working, thinking, waiting for
  its agents, or waiting for you.
- The percentage beside a name is its part of the session's usage, by Claude Code's own price
  estimate. Tokens are counted as Claude Code shows them. The limits are your plan's.
- At the bottom, the context is shown as in the desktop app: what fills it, and where it compacts by
  itself. Beside it are the limits, the 5-hour one counting down to its reset.
- The map sizes itself to the window, so there is nothing to scroll. The pin keeps it over other apps.
- An agent's model and effort are those it runs on, else those its file in `.claude/agents` sets, else
  the last ones seen. A built-in agent that has not run yet shows none.
- A tab has its project folder's name. With no folder it has the session's name from the desktop app,
  the one thing read from its transcript in `~/.claude/projects`.
- Your agents are listed from their files in `.claude/agents`, so a new one shows up by itself, and a
  deleted one goes. Built-in and plugin agents are the ones a session has offered.
- A session leaves the list when it closes, or a minute after it stops writing.
- The gear button opens the settings: light or dark, which follows Windows until you pick one, and a
  color theme.

Build it, then open `src-tauri/target/release/agent-map.exe`:

    cargo build --release --manifest-path src-tauri/Cargo.toml

A build without `--release` opens a terminal beside the window, for errors.

Test it:

    cargo test --manifest-path src-tauri/Cargo.toml
    node --test ui/model.test.js
    claude plugin test mod

The mod is in `mod`. It is installed for every session of this user, and read from this folder:

    claude plugin marketplace add <path to this folder>
    claude plugin install session-panel@agent-map --scope user

`claude plugin disable session-panel@agent-map` turns it off. It is one file that shares
facts and nothing else; what they mean and how they look is up to the app, in `ui`. Neither uses
any Claude usage.
