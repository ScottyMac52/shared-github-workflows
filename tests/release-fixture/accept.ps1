$ErrorActionPreference = 'Stop'
if ($env:CI_DESKTOP_MODE -ne 'hosted-test') { throw 'Expected hosted acceptance' }
$installer = Join-Path $env:CI_PAYLOAD_DIR $env:SETUP_FILENAME
if ((Get-Content -LiteralPath $installer -Raw) -ne 'TEST ONLY - NOT AN INSTALLER') { throw 'Fixture mismatch' }
if (-not (Test-Path -LiteralPath (Join-Path $env:CI_PAYLOAD_DIR 'app.zip'))) { throw 'Missing ZIP' }
if (-not $env:CI_ACCEPTANCE_EVIDENCE_PATH) { throw 'Missing acceptance evidence destination' }
New-Item -ItemType Directory -Path (Split-Path -Parent $env:CI_ACCEPTANCE_EVIDENCE_PATH) -Force | Out-Null
@{
    version = $env:RELEASE_VERSION
    sourceCommit = $env:CI_SOURCE_COMMIT
    checks = @('fixture installer bytes', 'fixture ZIP exists')
} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $env:CI_ACCEPTANCE_EVIDENCE_PATH -Encoding utf8NoBOM
