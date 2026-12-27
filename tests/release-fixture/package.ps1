$ErrorActionPreference = 'Stop'
New-Item -ItemType Directory -Path dist -Force | Out-Null
[IO.File]::WriteAllText((Join-Path (Resolve-Path dist) $env:SETUP_FILENAME), 'TEST ONLY - NOT AN INSTALLER')
[IO.File]::WriteAllText((Join-Path (Resolve-Path dist) 'portable.txt'), 'fixture payload')
Compress-Archive -Path dist/portable.txt -DestinationPath dist/app.zip
