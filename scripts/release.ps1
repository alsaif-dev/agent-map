# Makes a release, ready to upload: every system's installer and one latest.json. Publishes nothing.
# Windows x64 is built here; the others are those GitHub built from this same commit, without the key, so
# the commit has to be pushed to main first. All updater files are signed here, after everything is built:
# a build runs other people's code (build scripts, macros), which gets neither the key nor its password.
# powershell -ExecutionPolicy Bypass -File scripts\release.ps1 [-Key <path to agent-map.key>]
param([string]$Key = "$env:USERPROFILE\.tauri\agent-map.key")

function Stop-Release($why) { Write-Host "FAILED: $why"; exit 1 }

if (-not (Test-Path $Key)) { Write-Host "There is no signing key at $Key"; exit 1 }
$cargo = (Get-Command cargo -ErrorAction SilentlyContinue).Source
if (-not $cargo) { $cargo = "$env:USERPROFILE\.cargo\bin\cargo.exe" }
$repo = Split-Path $PSScriptRoot
# Nothing left in this shell reaches the tests or the build either.
Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PATH, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue

node "$PSScriptRoot\check-versions.mjs"
if ($LASTEXITCODE -ne 0) { Stop-Release 'see the message above. Nothing was built.' }
# A program or a .cmd: an npm install has a claude.ps1 too, which cannot be started as one.
$claude = (Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $claude) { Stop-Release 'claude was not found, so the mod cannot be tested. Nothing was built.' }
if (-not (Get-Command gh -ErrorAction SilentlyContinue)) { Stop-Release 'gh (GitHub CLI) was not found. Nothing was built.' }

# What is built here has to be what GitHub built.
$changed = git -C $repo status --porcelain
if ($LASTEXITCODE -ne 0 -or $changed) { Stop-Release 'there are changes that are not committed. Nothing was built.' }
$commit = git -C $repo rev-parse HEAD
git -C $repo fetch --quiet origin main
if ($LASTEXITCODE -ne 0) { Stop-Release 'origin/main could not be fetched. Nothing was built.' }
# The tip and nothing older: a release is what main is.
$tip = git -C $repo rev-parse origin/main
if ($LASTEXITCODE -ne 0 -or $tip -ne $commit) {
    Stop-Release "this folder is at commit $commit, and origin/main is at $tip. Release the tip of main: push or pull first. Nothing was built."
}

$downloads = Join-Path ([IO.Path]::GetTempPath()) "agent-map-release-$commit"
# Whatever ends the script from here, what was downloaded goes with it.
try {
    Push-Location $repo
    try {
        $published = gh release view --json tagName
        if ($LASTEXITCODE -ne 0) { Stop-Release 'the latest published release could not be read (see above). Nothing was built.' }
        node "$PSScriptRoot\release-files.mjs" newer ($published | ConvertFrom-Json).tagName
        if ($LASTEXITCODE -ne 0) { Stop-Release 'see the message above. Raise the version. Nothing was built.' }
        $listed = gh run list --workflow bundles.yml --branch main --commit $commit --limit 20 --json 'databaseId,headSha,status,conclusion'
        if ($LASTEXITCODE -ne 0) { Stop-Release 'GitHub could not be asked (see above). Nothing was built.' }
        $parsed = $listed | ConvertFrom-Json
        $runs = @($parsed | Where-Object { $_ -and $_.headSha -eq $commit })
        $run = $runs | Where-Object { $_.conclusion -eq 'success' } | Select-Object -First 1
        if (-not $run) {
            $run = $runs | Where-Object { $_.status -ne 'completed' } | Select-Object -First 1
            if (-not $run) {
                Stop-Release "GitHub has no good build of commit $commit. Push it to main, or rerun its failed Bundles run, then run this again. Nothing was built."
            }
            Write-Host 'Waiting for GitHub to finish building...'
            gh run watch $run.databaseId --exit-status --interval 30
            if ($LASTEXITCODE -ne 0) { Stop-Release "GitHub's build failed. Nothing was built." }
        }
        if (Test-Path $downloads) { Remove-Item $downloads -Recurse -Force }
        Write-Host "Fetching what GitHub built..."
        gh run download $run.databaseId --dir $downloads
        if ($LASTEXITCODE -ne 0) { Stop-Release 'the builds could not be downloaded. Nothing was built.' }
        node "$PSScriptRoot\release-files.mjs" check $downloads $commit
        if ($LASTEXITCODE -ne 0) { Stop-Release 'see the message above. Nothing was built.' }
    }
    finally { Pop-Location }

    # Side by side, each into files of its own, shown where it fails.
    Write-Host 'Running the tests...'
    $suites = @(
        @{ Name = 'node tests'; File = 'node'; Arguments = '--test ui/*.test.js scripts/*.test.mjs' },
        @{ Name = 'cargo test'; File = $cargo; Arguments = 'test --locked --manifest-path src-tauri/Cargo.toml' },
        @{ Name = 'mod tests'; File = $claude; Arguments = 'plugin test mod' }
    )
    foreach ($one in $suites) {
        $one.Output = [IO.Path]::GetTempFileName()
        $one.Errors = [IO.Path]::GetTempFileName()
        $one.Run = Start-Process $one.File $one.Arguments -WorkingDirectory $repo -NoNewWindow -PassThru `
            -RedirectStandardOutput $one.Output -RedirectStandardError $one.Errors
        # Without its handle taken now, the exit code is lost.
        $null = $one.Run.Handle
    }
    $failed = @()
    foreach ($one in $suites) {
        $one.Run.WaitForExit()
        if ($one.Run.ExitCode -ne 0) {
            Get-Content $one.Output, $one.Errors -Encoding UTF8
            $failed += $one.Name
        }
        Remove-Item $one.Output, $one.Errors
    }
    if ($failed) { Stop-Release "$($failed -join ', '). Nothing was built." }

    $target = "$repo\src-tauri\target\release\bundle"
    $release = "$target\release"
    # So that nothing of an earlier build is taken for this one's.
    Remove-Item "$target\nsis\*-setup.exe", "$target\nsis\*.sig" -ErrorAction SilentlyContinue
    if (Test-Path $release) { Remove-Item $release -Recurse -Force }

    # Asked for, never an argument: PowerShell keeps typed commands in a file, as plain text.
    $secure = Read-Host 'Password of the signing key' -AsSecureString
    Push-Location "$repo\src-tauri"
    try { & $cargo tauri build; $code = $LASTEXITCODE }
    finally { Pop-Location }
    if ($code -ne 0) { Stop-Release 'the build failed (see above). Nothing was signed.' }
    # The build takes long enough for the folder to have changed under it.
    $head = git -C $repo rev-parse HEAD
    $changed = git -C $repo status --porcelain
    if ($LASTEXITCODE -ne 0 -or $changed -or $head -ne $commit) {
        Stop-Release "the folder is no longer commit $commit as GitHub built it. Nothing was signed."
    }

    node "$PSScriptRoot\release-files.mjs" gather $downloads "$target\nsis" $release $commit
    if ($LASTEXITCODE -ne 0) { Stop-Release 'see the message above. Nothing was signed.' }
    $version = (Get-Content "$repo\src-tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version
    $names = @(node "$PSScriptRoot\release-files.mjs" updaters)
    $code = 1
    try {
        # Set for the signing alone.
        $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (New-Object System.Net.NetworkCredential('', $secure)).Password
        foreach ($name in $names) {
            & $cargo tauri signer sign --private-key-path $Key --app-version $version "$release\$name" | Out-Null
            $code = $LASTEXITCODE
            if ($code -ne 0) { break }
        }
    }
    finally { Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue }
    if ($code -eq 0) {
        node "$PSScriptRoot\release-files.mjs" latest $release
        $code = $LASTEXITCODE
    }
}
finally { Remove-Item $downloads -Recurse -Force -ErrorAction SilentlyContinue }
if ($code -eq 0) { Write-Host "DONE: upload every file in $release to the release v$version." } else { Write-Host 'FAILED: see the message above.' }
exit $code
