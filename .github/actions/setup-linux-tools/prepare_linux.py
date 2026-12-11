"""Prepare service-owned Linux tools without sudo or changes to the host's PATH."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tarfile
import urllib.request


def select_asset(release, pattern):
    """Reject ambiguous assets or releases without a published SHA256 digest."""
    matches = [asset for asset in release['assets'] if re.fullmatch(pattern, asset['name'])]
    if len(matches) != 1:
        raise ValueError('Expected exactly one official Linux x64 release asset')
    asset = matches[0]
    if not re.fullmatch(r'sha256:[a-fA-F0-9]{64}', asset.get('digest') or ''):
        raise ValueError('Official asset must provide a SHA256 digest')
    return asset


def verify_archive(archive, digest):
    with open(archive, 'rb') as source:
        actual = hashlib.file_digest(source, 'sha256').hexdigest()
    if actual.lower() != digest.split(':', 1)[1].lower():
        raise ValueError('Downloaded tool checksum mismatch')


def ensure_tool(command, repository, pattern, relative_executable, cache, temporary):
    existing = shutil.which(command)
    if existing:
        return Path(existing).parent
    request = urllib.request.Request(
        f'https://api.github.com/repos/{repository}/releases/latest',
        headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'shared-linux-runner-tools'})
    with urllib.request.urlopen(request, timeout=60) as response:
        release = json.load(response)
    version = release['tag_name']
    if not re.fullmatch(r'[A-Za-z0-9._-]+', version):
        raise ValueError('Unexpected release version')
    asset = select_asset(release, pattern)
    destination = cache / command / version
    executable = destination / relative_executable(asset['name'])
    if not executable.is_file():
        archive = temporary / asset['name']
        with urllib.request.urlopen(asset['browser_download_url'], timeout=120) as response, archive.open('wb') as output:
            shutil.copyfileobj(response, output)
        verify_archive(archive, asset['digest'])
        destination.mkdir(parents=True, exist_ok=True)
        with tarfile.open(archive) as package:
            package.extractall(destination, filter='data')
        if not executable.is_file():
            raise ValueError('Tool executable missing from verified archive')
        executable.chmod(executable.stat().st_mode | 0o111)
    return executable.parent


def main():
    if sys.platform != 'linux' or sys.version_info < (3, 12):
        raise RuntimeError('Use an Ubuntu x64 runner with Python 3.12 or newer')
    cache = Path(os.environ['RUNNER_TOOL_CACHE']) / 'shared-linux-tools'
    temporary = Path(os.environ['RUNNER_TEMP'])
    binary = temporary / 'shared-linux-bin'
    binary.mkdir(parents=True, exist_ok=True)
    for name in ('python', 'python3'):
        link = binary / name
        if not link.is_symlink():
            link.symlink_to(sys.executable)
    paths = [binary]
    if os.environ.get('INSTALL_POWERSHELL') == 'true':
        paths.append(ensure_tool('pwsh', 'PowerShell/PowerShell', r'powershell-.*-linux-x64\.tar\.gz',
                                 lambda _: 'pwsh', cache, temporary))
    if os.environ.get('INSTALL_GITHUB_CLI') == 'true':
        paths.append(ensure_tool('gh', 'cli/cli', r'gh_.*_linux_amd64\.tar\.gz',
                                 lambda name: name.removesuffix('.tar.gz') + '/bin/gh', cache, temporary))
    dotnet = cache / 'dotnet'
    dotnet.mkdir(parents=True, exist_ok=True)
    with open(os.environ['GITHUB_PATH'], 'a', encoding='utf-8') as output:
        output.write(''.join(str(path) + '\n' for path in paths))
    with open(os.environ['GITHUB_ENV'], 'a', encoding='utf-8') as output:
        output.write(f'DOTNET_INSTALL_DIR={dotnet}\n')
    print(f'Linux service tools prepared under {cache}')


if __name__ == '__main__':
    main()
