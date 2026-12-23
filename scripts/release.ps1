# Runs the tests, then builds the signed installer and its latest.json. Publishes nothing.
# powershell -ExecutionPolicy Bypass -File scripts\release.ps1 [-Key <path to agent-map.key>]
param([string]$Key = "$env:USERPROFILE\.tauri\agent-map.key")

if (-not (Test-Path $Key)) { Write-Host "There is no signing key at $Key"; exit 1 }
$cargo = (Get-Command cargo -ErrorAction SilentlyContinue).Source
if (-not $cargo) { $cargo = "$env:USERPROFILE\.cargo\bin\cargo.exe" }

node "$PSScriptRoot\check-versions.mjs"
if ($LASTEXITCODE -ne 0) { Write-Host 'FAILED: see the message above. Nothing was built.'; exit 1 }
# A program or a .cmd: an npm install has a claude.ps1 too, which cannot be started as one.
$claude = (Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
if (-not $claude) { Write-Host 'FAILED: claude was not found, so the mod cannot be tested. Nothing was built.'; exit 1 }

# Side by side, each into files of its own, shown where it fails.
Write-Host 'Running the tests...'
$suites = @(
    @{ Name = 'node tests'; File = 'node'; Arguments = '--test ui/*.test.js' },
    @{ Name = 'cargo test'; File = $cargo; Arguments = 'test --locked --manifest-path src-tauri/Cargo.toml' },
    @{ Name = 'mod tests'; File = $claude; Arguments = 'plugin test mod' }
)
foreach ($one in $suites) {
    $one.Output = [IO.Path]::GetTempFileName()
    $one.Errors = [IO.Path]::GetTempFileName()
    $one.Run = Start-Process $one.File $one.Arguments -WorkingDirectory (Split-Path $PSScriptRoot) -NoNewWindow -PassThru `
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
if ($failed) { Write-Host "FAILED: $($failed -join ', '). Nothing was built."; exit 1 }

$bundle = "$PSScriptRoot\..\src-tauri\target\release\bundle\nsis"
# So that nothing of an earlier build is taken for this one's.
Remove-Item "$bundle\*.sig", "$bundle\latest.json" -ErrorAction SilentlyContinue

# Asked for, never an argument: PowerShell keeps typed commands in a file, as plain text.
$secure = Read-Host 'Password of the signing key' -AsSecureString
$code = 1
Push-Location "$PSScriptRoot\..\src-tauri"
try {
    $env:TAURI_SIGNING_PRIVATE_KEY = $Key
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = (New-Object System.Net.NetworkCredential('', $secure)).Password
    & $cargo tauri build --config tauri.release.conf.json
    $code = $LASTEXITCODE
    if ($code -eq 0) {
        node "$PSScriptRoot\latest-json.mjs"
        $code = $LASTEXITCODE
    }
}
finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY, Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
    Pop-Location
}
if ($code -eq 0) { Write-Host 'DONE: the signed installer is ready.' } else { Write-Host 'FAILED: see the message above.' }
exit $code
