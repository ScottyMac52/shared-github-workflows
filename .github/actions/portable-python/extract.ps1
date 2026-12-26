param([Parameter(Mandatory=$true)][string]$Archive,[Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$rootPath = [IO.Path]::GetFullPath($Root)
$prefix = $rootPath.TrimEnd('\') + '\'
$zip = [IO.Compression.ZipFile]::OpenRead($Archive)
$seen = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
$total = 0L
try {
    foreach ($entry in $zip.Entries) {
        $name = $entry.FullName.Replace('\','/')
        if ($name.StartsWith('/') -or $name.Contains(':') -or ($name.Split('/') -contains '..') -or ($name.Split('/') -contains '.')) { throw 'Unsafe archive path' }
        if (-not $name.StartsWith('tools/', [StringComparison]::Ordinal)) { continue }
        $relative = $name.TrimEnd('/')
        if (-not $relative) { throw 'Empty archive path' }
        $target = [IO.Path]::GetFullPath((Join-Path $rootPath ($relative.Replace('/','\'))))
        if (-not $target.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Archive path escapes destination' }
        if (-not $seen.Add($target)) { throw 'Duplicate archive path' }
        $total += $entry.Length
        if ($total -gt 512MB) { throw 'Oversized extracted Python package' }
        if ($name.EndsWith('/')) { [IO.Directory]::CreateDirectory($target) | Out-Null; continue }
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
        $inputStream = $entry.Open()
        $outputStream = [IO.File]::Open($target,[IO.FileMode]::CreateNew)
        try { $inputStream.CopyTo($outputStream) } finally { $outputStream.Dispose(); $inputStream.Dispose() }
    }
} finally { $zip.Dispose() }
if (-not (Test-Path -LiteralPath (Join-Path $rootPath 'tools\python.exe') -PathType Leaf)) { throw 'Missing portable Python executable' }
