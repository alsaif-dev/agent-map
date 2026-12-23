# Building Agent Map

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
2. Build it. The script asks for the key's password; `-Key <path>` says where the key is, if not in
   `%USERPROFILE%\.tauri\agent-map.key`.

   ```
   powershell -ExecutionPolicy Bypass -File scripts\release.ps1
   ```

   First it checks that the version numbers agree and runs all the tests, so it needs `node` and
   `claude` too.

   Never type the password as part of a command: PowerShell saves commands to a history file, as plain
   text.

3. On GitHub, publish a release tagged `v<version>` with the installer and `latest.json` from
   `src-tauri\target\release\bundle\nsis`. Do not mark it a pre-release: the app asks for the latest.

A normal `cargo tauri build` needs no key.

## Tests

    cargo test --manifest-path src-tauri/Cargo.toml
    node --test ui/*.test.js
    claude plugin test mod

GitHub runs them all on every push to `main` and on pull requests.
