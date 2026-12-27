$ErrorActionPreference = 'Stop'
if ($env:CI_DESKTOP_MODE -ne 'hosted-test') { throw 'Expected hosted acceptance' }
$installer = Join-Path $env:CI_PAYLOAD_DIR $env:SETUP_FILENAME
if ((Get-Content -LiteralPath $installer -Raw) -ne 'TEST ONLY - NOT AN INSTALLER') { throw 'Fixture mismatch' }
if (-not (Test-Path -LiteralPath (Join-Path $env:CI_PAYLOAD_DIR 'app.zip'))) { throw 'Missing ZIP' }
