"""Language-independent CI policy and diagnostics. Shared by .NET and Python adapters."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import xml.etree.ElementTree as ET

def require(condition, message):
    if not condition:
        raise ValueError(message)

def number(value, low, high):
    n = float(value)
    require(math.isfinite(n) and low <= n <= high, "Invalid numeric metric")
    return n

def boolean(value):
    require(value in ("true", "false"), "Invalid boolean")
    return value == "true"

def list_paths(value, suffixes, required=False):
    data = json.loads(value)
    require(isinstance(data, list) and len(data) <= 100 and all(isinstance(s, str) for s in data), "Expected JSON path array")
    require(not required or bool(data), "At least one test project is required")
    require(len({s.casefold() for s in data}) == len(data), "Duplicate path")
    for s in data:
        path_syntax(s, suffixes)
    return data

def path_syntax(value, suffixes):
    require(isinstance(value, str) and len(value) <= 240 and re.fullmatch(r"[A-Za-z0-9_. -]+(?:/[A-Za-z0-9_. -]+)*", value), "Invalid repository-relative path")
    require(all(p not in (".", "..") and p == p.strip() and not p.endswith(".") and not p.startswith(".") for p in value.split("/")), "Unsafe path")
    require(suffixes is None or Path(value).suffix.lower() in suffixes, "Unsupported project/script type")
    return value

def safe_path(root, value, suffixes, directory=False):
    path_syntax(value, suffixes)
    target = root
    for part in value.split("/"):
        target /= part
        require(not target.is_symlink() and not (hasattr(target, "is_junction") and target.is_junction()), "Linked repository paths forbidden")
    require((target.is_dir() if directory else target.is_file()) and target.resolve().is_relative_to(root), "Missing or escaping project/script path")
    return target.resolve()

def child_env(root, diag, stage, commit):
    blocked = ("INPUT_", "ACTIONS_RUNTIME_", "ACTIONS_ID_TOKEN_", "ACTIONS_RESULTS_", "GIT_")
    denied = {"GITHUB_TOKEN", "GH_TOKEN", "GITHUB_STATE", "GITHUB_OUTPUT", "GITHUB_ENV", "GITHUB_PATH", "GITHUB_STEP_SUMMARY"}
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(blocked) and k.upper() not in denied}
    env.update(CI_SOURCE_COMMIT=commit, CI_STAGE=stage, CI_WORKSPACE=str(root), CI_DIAGNOSTICS_DIR=str(diag),
               DOTNET_NOLOGO="1", DOTNET_CLI_TELEMETRY_OPTOUT="1")
    return env

def invoke(args, cwd, env, log):
    log.parent.mkdir(parents=True, exist_ok=True)
    print("Running " + log.stem, flush=True)
    with log.open("wb") as stream:
        try:
            result = subprocess.run([str(a) for a in args], cwd=cwd, env=env, stdout=stream,
                                    stderr=subprocess.STDOUT, shell=False, check=False)
            if result.returncode != 0:
                print(f"{log.stem} failed (exit code {result.returncode}); see stage diagnostics.", flush=True)
            return result.returncode == 0
        except OSError as exc:
            stream.write(str(exc).encode("utf-8", errors="replace"))
            print(f"{log.stem} could not launch (errno {exc.errno}, winerror {getattr(exc, 'winerror', None)}); see stage diagnostics.", flush=True)
            return False

def verified_manifest(directory, commit, run_id, attempt):
    # Diagnostics only: confirm the downloaded file inventory and provenance from Phase 1A.
    manifest = json.loads((directory / "shared-ci-manifest.json").read_text(encoding="utf-8"))
    require(manifest.get("schema") == 1 and manifest.get("commit") == commit and manifest.get("runId") == run_id
            and manifest.get("attempt") == attempt, "Diagnostic manifest identity mismatch")
    actual = {}
    for p in directory.rglob("*"):
        require(not p.is_symlink() and not (hasattr(p, "is_junction") and p.is_junction()), "Linked diagnostic entry")
        if p.is_file():
            rel = p.relative_to(directory).as_posix()
            if rel != "shared-ci-manifest.json":
                with p.open("rb") as stream:
                    digest = hashlib.file_digest(stream, "sha256").hexdigest()
                actual[rel] = (p.stat().st_size, digest)
    expected = {}
    for row in manifest["files"]:
        name = row["path"]
        require(name not in expected, "Duplicate manifest path")
        expected[name] = (row["size"], row["sha256"])
    require(bool(expected) and actual == expected, "Diagnostic file inventory/digest mismatch")

def output(name, value):
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as stream:
        stream.write(f"{name}={value}\n")

def crap_score(complexity, coverage):
    require(isinstance(complexity, int) and complexity >= 1, "Invalid complexity")
    coverage = number(coverage, 0, 100)
    return complexity ** 2 * (1 - coverage / 100) ** 3 + complexity

def aggregate(workspace, o, allowed_stages, directory_name, title, validate):
    validate(o)
    isolated = os.environ.get("SHARED_CI_SUMMARY_DIRECTORY", "")
    if isolated:
        require(re.fullmatch(r"shared-report-[A-Za-z0-9]+", isolated), "Invalid isolated report directory")
        directory_name = isolated
    directory = workspace / directory_name
    require(not directory.is_symlink() and not (hasattr(directory, "is_junction") and directory.is_junction()), "Linked diagnostics directory")
    directory.mkdir(exist_ok=True)
    expected = json.loads(o["required_stages"])
    require(isinstance(expected, list) and bool(expected) and set(expected) <= set(allowed_stages) and len(expected) == len(set(expected)), "Invalid expected stage list")
    run, attempt = os.environ["GITHUB_RUN_ID"], os.environ["GITHUB_RUN_ATTEMPT"]
    # download-artifact extracts a single match directly into its target even
    # with merge-multiple disabled; multiple matches have named subdirectories.
    # Accept the flat layout only for one planned stage and only after checking
    # the entire original manifest. Nest it before writing aggregate metadata
    # so the stage manifest cannot collide with the new aggregate manifest.
    require(not directory.is_symlink() and not (hasattr(directory, "is_junction") and directory.is_junction()), "Linked diagnostics directory")
    manifest = directory / "shared-ci-manifest.json"
    if manifest.exists() or manifest.is_symlink():
        require(len(expected) == 1, "Flat diagnostic artifact requires exactly one planned stage")
        child = directory / f'{o["artifact_prefix"]}-{expected[0]}-{run}-{attempt}'
        require(not child.exists() and not child.is_symlink(), "Mixed flat and named diagnostic layout")
        require(manifest.is_file() and not manifest.is_symlink(), "Invalid flat diagnostic manifest")
        verified_manifest(directory, o["source_commit"], run, attempt)
        entries = list(directory.iterdir())
        child.mkdir()
        for entry in entries:
            entry.rename(child / entry.name)
    errors, rows = [], []
    for stage in expected:
        name = f'{o["artifact_prefix"]}-{stage}-{run}-{attempt}'
        try:
            child = directory / name
            require(child.is_dir() and not child.is_symlink(), "Diagnostic artifact missing")
            verified_manifest(child, o["source_commit"], run, attempt)
            result = json.loads((child / "report/quality.json").read_text(encoding="utf-8"))
            require(result.get("stage") == stage, "Stage report mismatch")
            rows.append(dict(stage=stage, report=f"{name}/report/index.html", passed=result.get("passed") is True))
            if result.get("passed") is not True:
                errors.append(f"{stage}: reported failed quality")
        except (ValueError, TypeError, KeyError, OSError) as exc:
            errors.append(f"{stage}: {exc}")
    (directory / "aggregate.json").write_text(json.dumps(dict(stages=rows, errors=errors), indent=2), encoding="utf-8")
    import html
    (directory / "index.html").write_text("<!doctype html><meta charset=utf-8><title>" + html.escape(title) + "</title><h1>" + html.escape(title) + "</h1><ul>"
        + "".join(f'<li><a href="{html.escape(r["report"], quote=True)}">{html.escape(r["stage"])}</a>: {"PASS" if r["passed"] else "FAIL"}</li>' for r in rows)
        + "</ul><ul>" + "".join("<li>" + html.escape(e) + "</li>" for e in errors) + "</ul>", encoding="utf-8")
    output("diagnostics_dir", directory.name)
    return 1 if errors else 0


def document(path, tag, *, allow_cobertura_doctype=False):
    path = Path(path)
    require(0 < path.stat().st_size <= 256 * 1024 * 1024, "Missing or oversized report")
    data = path.read_bytes()
    require(0 < len(data) <= 256 * 1024 * 1024, "Missing or oversized report")
    if allow_cobertura_doctype:
        require(tag == "coverage", "Cobertura declaration is only valid for coverage XML")
        # ReportGenerator emits this exact external declaration. Remove it before parsing;
        # never resolve it or allow any other DTD, internal subset, or entity declaration.
        data = re.sub(
            rb'\A((?:\xef\xbb\xbf)?(?:<\?xml version="1\.0" encoding="utf-8"\?>)?[ \t\r\n]*)'
            rb'<!DOCTYPE coverage SYSTEM "http://cobertura.sourceforge.net/xml/coverage-04.dtd">',
            rb'\1', data, count=1,
        )
    plain = data.replace(b"\x00", b"").upper()
    require(b"<!DOCTYPE" not in plain and b"<!ENTITY" not in plain, "DTD/entities are forbidden")
    root = ET.fromstring(data)
    for node in root.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    require(root.tag == tag, f"Expected {tag} XML")
    return root

def count(value):
    require(isinstance(value, str) and value.isascii() and value.isdecimal(), "Invalid counter")
    return int(value)

