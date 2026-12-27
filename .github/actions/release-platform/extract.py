"""Extract bounded flat regular files from a verified Actions ZIP."""
import pathlib
import re
import shutil
import stat
import sys
import zipfile
def extract(archive, dest):
    root = pathlib.Path(dest)
    if list(root.iterdir()):
        raise ValueError("Destination must be empty")
    with zipfile.ZipFile(archive) as z:
        entries = z.infolist()
        if not 3 <= len(entries) <= 55 or sum(i.file_size for i in entries) > 20 * 1024**3:
            raise ValueError("Invalid payload size or file count")
        seen = set()
        for i in entries:
            n = i.filename
            mode = i.external_attr >> 16
            if (not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_. -]{0,254}", n)
                    or n.endswith((" ", ".")) or n.casefold() in seen
                    or re.match(r"(?i)^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", n)
                    or i.is_dir() or stat.S_IFMT(mode) not in (0, stat.S_IFREG)
                    or i.flag_bits & 1 or i.file_size <= 0):
                raise ValueError("Unsafe, linked, encrypted or empty payload entry")
            seen.add(n.casefold())
            with z.open(i) as src, (root / n).open("xb") as out:
                shutil.copyfileobj(src, out, length=1024 * 1024)
            if (root / n).stat().st_size != i.file_size:
                raise ValueError("Extracted file size mismatch")
if __name__ == "__main__":
    extract(*sys.argv[1:])
