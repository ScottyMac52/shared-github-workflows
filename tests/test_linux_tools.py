"""Verify tool provenance and extraction failures without downloading or running tools."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('linux_tools', Path(__file__).parents[1] / '.github/actions/setup-linux-tools/prepare_linux.py')
tools = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tools)


class LinuxToolsTests(unittest.TestCase):
    def test_ambiguous_release_asset_is_rejected(self):
        asset = {'name': 'tool-linux-x64.tar.gz', 'digest': 'sha256:' + 'a' * 64}
        with self.assertRaises(ValueError):
            tools.select_asset({'assets': [asset, asset]}, r'tool-linux-x64\.tar\.gz')

    def test_missing_digest_is_rejected(self):
        with self.assertRaises(ValueError):
            tools.select_asset({'assets': [{'name': 'tool-linux-x64.tar.gz'}]}, r'tool-linux-x64\.tar\.gz')

    def test_existing_system_tool_does_not_download(self):
        with patch.object(tools.shutil, 'which', return_value='/usr/bin/tool'), patch.object(tools.urllib.request, 'urlopen') as network:
            result = tools.ensure_tool('tool', 'owner/repo', 'pattern', lambda _: 'tool', Path('/cache'), Path('/tmp'))
            self.assertEqual(Path('/usr/bin'), result)
            network.assert_not_called()

    def provision(self, member, valid_hash=True):
        buffer = io.BytesIO()
        with tarfile.open(fileobj=buffer, mode='w:gz') as package:
            entry = tarfile.TarInfo(member)
            entry.size = 4
            package.addfile(entry, io.BytesIO(b'tool'))
        archive = buffer.getvalue()
        digest = hashlib.sha256(archive).hexdigest() if valid_hash else '0' * 64
        metadata = {'tag_name': 'v1', 'assets': [{'name': 'tool-linux-x64.tar.gz', 'digest': 'sha256:' + digest,
                     'browser_download_url': 'https://github.com/owner/repo/releases/download/v1/tool-linux-x64.tar.gz'}]}
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with patch.object(tools.shutil, 'which', return_value=None), patch.object(tools.urllib.request, 'urlopen',
                    side_effect=[io.BytesIO(json.dumps(metadata).encode()), io.BytesIO(archive)]):
                path = tools.ensure_tool('tool', 'owner/repo', r'tool-linux-x64\.tar\.gz', lambda _: 'tool', root / 'cache', root)
                self.assertEqual(b'tool', (path / 'tool').read_bytes())

    def test_verified_tool_is_extracted(self):
        self.provision('tool')

    def test_checksum_mismatch_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'checksum mismatch'):
            self.provision('tool', valid_hash=False)

    def test_archive_cannot_escape_tool_cache(self):
        with self.assertRaises(tarfile.OutsideDestinationError):
            self.provision('../../../escaped')


if __name__ == '__main__':
    unittest.main()
