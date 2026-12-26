$ErrorActionPreference = 'Stop'
if ($env:CI_STAGE -ne 'windows-smoke') { throw 'Expected hosted smoke stage' }
if ($env:GITHUB_TOKEN) { throw 'Unexpected GitHub token' }
Set-Content -LiteralPath (Join-Path $env:CI_DIAGNOSTICS_DIR 'fixture-smoke.txt') -Value 'Passed'
