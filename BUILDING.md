# Building Agent Map

With Rust installed:

    cargo build --release --manifest-path src-tauri/Cargo.toml

Then open `src-tauri\target\release\agent-map.exe` (`agent-map` on macOS and Linux). On Windows a build
without `--release` opens a terminal beside the window, for errors.

Linux also needs these, as on Ubuntu:

    sudo apt-get install libwebkit2gtk-4.1-dev build-essential file patchelf xdg-utils libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libfuse2

For the installer:

    cargo install tauri-cli --version ^2
    cd src-tauri
    cargo tauri build

It lands in `src-tauri/target/release/bundle`: `nsis` on Windows, `macos` and `dmg` on macOS, `appimage`
on Linux (`tauri.macos.conf.json` and `tauri.linux.conf.json`). A build runs only on its own system; a Mac
builds for both kinds of Mac, the other one with `--target`.

The program takes what the settings' buttons do as flags, for scripts and tests: `--connect`,
`--disconnect`, `--autostart-on`, `--autostart-off` and `--update`. One at a time: with more, nothing is
done and it ends with 2. `--connect` and `--disconnect` run by
themselves and end with a code that says whether they worked. So do `--autostart-on`, `--autostart-off`
and a failed `--update` where the app is not open. Where it is open, those three are handed to the open
app: the second start ends with 0, which says only that it was handed over, and a failure is shown by the
open app as a notification.

To have Claude Code read the plugin from your copy of this repository, so that changes to `mod` count
at the next session:

    claude plugin marketplace add <path to this folder>
    claude plugin install session-panel@agent-map --scope user

## Releasing

**Once:** make the signing key, outside the repository, and give it a password.

```
cargo tauri signer generate -w <path outside the repository>/agent-map.key
```

Keep the key and its password, and back both up: installed copies take updates signed with this key
and no other. Put the contents of `agent-map.key.pub` into `plugins.updater.pubkey` in
`src-tauri/tauri.conf.json` and commit it. A copy built before that says it cannot install updates,
so it has to be replaced by hand once.

**Each release:**

1. Raise `version` in `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, and commit both with
   `Cargo.lock`.
2. Push the commit to `main`. GitHub's **Bundles** workflow builds Windows (x64 and ARM), both Macs (both
   on an Intel Mac) and Linux from it, with no key and publishing nothing.
3. Run the script, on Linux, macOS or Windows. It asks for the key's password; `--key <path>` says where
   the key is, if not in `~/.tauri/agent-map.key`.

   ```
   node scripts/release.mjs
   ```

   It waits for GitHub's build of exactly that commit and downloads it, checks that the version numbers
   agree and runs all the tests, then signs every system's update file, checks each signature against the
   app's public key and writes one `latest.json`. It stops, saying why, where the commit is not the tip of
   `origin/main`, the version is not newer than the latest published release, any system is missing or its
   file is not the one GitHub built, or the folder changes while it runs. It needs Node 21 or later, `git`,
   `cargo`, `claude`, a signed-in `gh` (GitHub CLI), a terminal and no uncommitted changes. The signing itself is
   Tauri's CLI, fetched with `npx`.

   The password is only ever typed at the script's prompt. Never make it part of a command: shells save
   commands to a history file, as plain text.

4. On GitHub, publish a release tagged `v<version>` with every file in
   `src-tauri/target/release/bundle/release`. Do not mark it a pre-release: the app asks for the latest.

5. Then point the download links at the top of `README.md` at the new version, and push that.

A normal `cargo tauri build` needs no key. The macOS app is signed ad hoc and not notarized.

## Tests

    cargo test --manifest-path src-tauri/Cargo.toml
    node --test ui/*.test.js scripts/*.test.mjs
    claude plugin test mod

GitHub runs them all on Windows on every push to `main` and on pull requests. The **Bundles** workflow
also runs the Rust tests where it builds Windows, the Intel Mac and Linux (not for Apple silicon,
whose app it builds on an Intel Mac).
