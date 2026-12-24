# Privacy

Agent Map goes to the network only when you click **Check for updates** in the settings, and
**Update and restart** after it, or when you start it with `--update`, which does both. Each asks
GitHub for a file of this project's latest release. The request carries what any web request does
(your IP address) and the name and version of the updater library; nothing about you, your sessions
or your usage. On Windows a proxy set there is used.

It also runs your `claude` command to see and change the connection (when you open the settings, or
when no session is open), and that command behaves as Claude Code does.

To find your home folder, the plugin reads the environment variables `USERPROFILE`, `HOME`, `OS` and `SystemRoot`.

**What is saved, in `.agent-map` in your home folder (`%USERPROFILE%\.agent-map` on Windows):**

- `sessions\<session id>.json`, one for each open session, written by the plugin. It holds:
  - the first 160 characters of your latest prompt;
  - agents' names and descriptions, and their task titles;
  - for calls now running or waiting for approval: the path of a file being read or edited, or the
    description Claude gave a command or an agent. Not the command itself, nor any file's contents;
  - up to 1500 characters of what each agent reported back;
  - the time each wait for you began;
  - the project folder's path, the model, and usage, context and limit numbers;
  - the plugin's version and, where Claude Code did not answer it, the names of those calls.
- `history.json`: for each day, project name, agent name and numbers, and the ids of recent sessions
  and agent runs with their last totals (those for 30 days). No prompts, task titles or paths. A project without a folder
  is recorded under its session's name, which may echo what you first asked.

On macOS and Linux the folder also holds `claude`, a copy of the plugin that comes with the app.

The app also reads your agent files in `.claude\agents` (yours and the project's) and, for a session
with no project folder or one whose folder's name another open session shares, its name from the
transcript in `.claude\projects`. Its own settings, window places and the list of agents are kept by
the system's web view: WebView2 in `%LOCALAPPDATA%\local.agent-map` on Windows, WebKit in
`~/Library/WebKit/local.agent-map` on macOS and `~/.local/share/local.agent-map` on Linux.

**When it is removed:** a session's file goes when the session closes; one left behind by a crash is
removed by the app after a day. History is kept for 366 days. A history file that could not be read is
set aside as `history.damaged*.json`, and stays until you delete it.

**To delete it:** settings, **Delete saved data** removes the history and the session files. Open
sessions write theirs again within seconds. Or delete the `.agent-map` folder yourself. On macOS and
Linux that also takes the plugin Claude Code is connected to: press **Disconnect** in the settings
first, or open Agent Map again afterwards, which puts it back.

## Notifications

A "Claude is done" notification shows the start of your latest prompt. Your system may keep it in its
notification list. Each kind of notification can be turned off in the settings.
