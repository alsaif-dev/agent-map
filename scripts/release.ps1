# Builds the signed installer and its latest.json. Publishes nothing.
# powershell -ExecutionPolicy Bypass -File scripts\release.ps1 [-Key <path to agent-map.key>]
param([string]$Key = "$env:USERPROFILE\.tauri\agent-map.key")

if (-not (Test-Path $Key)) { Write-Host "There is no signing key at $Key"; exit 1 }
$cargo = (Get-Command cargo -ErrorAction SilentlyContinue).Source
if (-not $cargo) { $cargo = "$env:USERPROFILE\.cargo\bin\cargo.exe" }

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
