$ErrorActionPreference = 'Stop'
# Verify that the provider's requested SDK is available to the package hook.
if ((dotnet --version) -notmatch '^10\.') { throw 'Expected the provider-provisioned .NET 10 SDK.' }
New-Item -ItemType Directory -Path dist -Force | Out-Null
[IO.File]::WriteAllText((Join-Path (Resolve-Path dist) $env:SETUP_FILENAME), 'TEST ONLY - NOT AN INSTALLER')
[IO.File]::WriteAllText((Join-Path (Resolve-Path dist) 'portable.txt'), 'fixture payload')
Compress-Archive -Path dist/portable.txt -DestinationPath dist/app.zip
