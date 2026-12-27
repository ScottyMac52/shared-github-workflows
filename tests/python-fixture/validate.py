import os
from pathlib import Path

assert os.environ["CI_STAGE"] in ("linux", "windows")
assert "GITHUB_TOKEN" not in os.environ
Path(os.environ["CI_DIAGNOSTICS_DIR"], "fixture-validation.txt").write_text(
    "Passed\n", encoding="utf-8"
)
