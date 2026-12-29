"""Fixed .NET CI command profiles; no shell command inputs or publication credentials."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from quality import document, trx, assembly_coverage, method_risk, publish
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "quality-common"))
from quality_support import require, number, boolean, list_paths, path_syntax, safe_path, child_env, invoke, verified_manifest, output, aggregate as aggregate_quality

PROJECT = (".csproj", ".fsproj", ".vbproj")
BUILD = PROJECT + (".sln", ".slnx")
HOOK = (".ps1", ".py", ".sh")
TOOL_VERSION = "5.5.11"

def includes(value):
    parts = re.split(r"%2[cC]|,", value)
    result = []
    for part in parts:
        match = re.fullmatch(r"\[([A-Za-z0-9_.-]+)\]\*", part)
        require(match is not None, "Use exact assembly filters, for example [Example.Domain]*")
        result.append(match.group(1))
    require(0 < len(result) <= 100 and len({s.casefold() for s in result}) == len(result), "Duplicate or excessive coverage assemblies")
    return result, "%2c".join(f"[{a}]*" for a in result)

def config(o):
    require(re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})", o["source_commit"]) and not re.fullmatch("0+", o["source_commit"]), "Invalid source commit")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,39}", o["artifact_prefix"]), "Invalid artifact prefix")
    require(re.fullmatch(r"\d+\.\d+\.(?:\d+|x)(?:-[A-Za-z0-9.-]+)?", o["dotnet_version"]), "Invalid SDK version")
    linux, windows = boolean(o["linux_tests"]), boolean(o["windows_tests"])
    require(linux or windows, "Enable at least one test OS")
    coverage = boolean(o["coverage_required"])
    os_matrix = o["coverage_os"]
    require(os_matrix in ("linux", "windows", "both"), "Invalid coverage OS")
    require(not coverage or os_matrix != "linux" or linux, "Linux coverage requires Linux tests")
    require(not coverage or os_matrix != "windows" or windows, "Windows coverage requires Windows tests")
    require(not coverage or os_matrix != "both" or (linux and windows), "Both coverage OS require both test stages")
    list_paths(o["test_projects"], PROJECT, True)
    list_paths(o["windows_test_projects"], PROJECT)
    list_paths(o["build_projects"], BUILD)
    list_paths(o["windows_build_projects"], BUILD)
    for name, types in (("presentation_project", BUILD), ("validation_script", HOOK), ("windows_validation_script", HOOK), ("smoke_script", HOOK)):
        if o[name]:
            path_syntax(o[name], types)
            require(not (name in ("windows_validation_script", "smoke_script") and o[name].lower().endswith(".sh")), "Windows hooks cannot be bash scripts")
    require(not windows or not o["validation_script"].lower().endswith(".sh"), "Cross-platform validation hook cannot be bash when Windows tests are enabled")
    boolean(o["verify_format"])
    number(o["line_threshold"], 0, 100)
    number(o["branch_threshold"], 0, 100)
    number(o["crap_ceiling"], 1, 100000)
    return includes(o["coverage_include"]) if coverage else ([], "")

def hook(script, stage):
    suffix = script.suffix.lower()
    if suffix == ".ps1":
        return ["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive",
                *(["-ExecutionPolicy", "RemoteSigned"] if stage != "linux" else []), "-File", script]
    if suffix == ".py":
        return [sys.executable, script]
    require(stage == "linux", "Bash hooks are Linux only")
    return ["bash", "--noprofile", "--norc", script]

def merge_coverage(root, diag, env, errors, run=invoke):
    with tempfile.TemporaryDirectory(prefix="reportgenerator-", dir=os.environ.get("RUNNER_TEMP")) as tmp:
        tool = Path(tmp)
        config_file = tool / "NuGet.Config"
        config_file.write_text('<?xml version="1.0"?><configuration><packageSources><clear/><add key="nuget.org" value="https://api.nuget.org/v3/index.json"/></packageSources></configuration>', encoding="utf-8")
        if not run(["dotnet", "tool", "install", "dotnet-reportgenerator-globaltool", "--tool-path", tool, "--version", TOOL_VERSION,
                    "--configfile", config_file], tool, env, diag / "logs/reportgenerator-install.log"):
            errors.append("Pinned ReportGenerator installation failed")
            return False
        executable = tool / ("reportgenerator.exe" if os.name == "nt" else "reportgenerator")
        if not run([executable, "-reports:" + (diag / "raw/**/*.opencover.xml").as_posix(),
                    "-targetdir:" + str(diag / "report/coverage"), "-sourcedirs:" + str(root),
                    "-reporttypes:Html;Cobertura;MarkdownSummaryGithub;JsonSummary;CsvSummary"],
                   root, env, diag / "logs/reportgenerator.log"):
            errors.append("ReportGenerator merge/HTML failed")
            return False
        return True

def execute(root, diag, o, run=invoke, merge=merge_coverage, platform=None):
    assemblies, include = config(o)
    stage = o["stage"]
    platform = platform or os.name
    require(stage in ("linux", "windows", "windows-smoke") and (stage == "linux") == (platform != "nt"), "Stage / runner OS mismatch")
    smoke = stage == "windows-smoke"
    coverage = boolean(o["coverage_required"]) and not smoke and o["coverage_os"] in (stage, "both")
    require(smoke or boolean(o["linux_tests"] if stage == "linux" else o["windows_tests"]), "Unexpected test stage")
    tests, builds, hooks = [], [], []
    if smoke:
        if o["presentation_project"]:
            builds.append(safe_path(root, o["presentation_project"], BUILD))
        if o["smoke_script"]:
            hooks.append(safe_path(root, o["smoke_script"], HOOK))
        require(bool(builds or hooks), "No smoke work configured")
    else:
        values = o["windows_test_projects"] if stage == "windows" and json.loads(o["windows_test_projects"]) else o["test_projects"]
        tests = [safe_path(root, p, PROJECT) for p in list_paths(values, PROJECT, True)]
        builds = [safe_path(root, p, BUILD) for p in list_paths(o["build_projects"], BUILD)]
        if stage == "windows":
            builds.extend(safe_path(root, p, BUILD) for p in list_paths(o["windows_build_projects"], BUILD))
        for name in ("validation_script", "windows_validation_script"):
            if o[name] and (name != "windows_validation_script" or stage == "windows"):
                hooks.append(safe_path(root, o[name], HOOK))
    commands = [hook(script, stage) for script in hooks]
    env = child_env(root, diag, stage, o["source_commit"])
    errors, outcomes, rows, risks, raw_open = [], [], [], [], []
    def step(args, label):
        ok = run(args, root, env, diag / "logs" / (label + ".log"))
        if not ok:
            errors.append(label + " failed")
        return ok
    for i, project in enumerate(dict.fromkeys(builds + tests)):
        name = f"build-{i:03d}"
        if not step(["dotnet", "restore", project], name + "-restore"):
            return outcomes, rows, risks, errors
        if not smoke and boolean(o["verify_format"]):
            if not step(["dotnet", "format", "style", project, "--verify-no-changes", "--no-restore", "--severity", "warn"], name + "-format"):
                return outcomes, rows, risks, errors
        if not step(["dotnet", "build", project, "--configuration", "Release", "--no-restore"], name + "-compile"):
            return outcomes, rows, risks, errors
    # Never test stale outputs following a failed restore/build/format.
    if not errors:
        for i, project in enumerate(tests):
            raw = diag / "raw" / f"project-{i:03d}"
            raw.mkdir(parents=True, exist_ok=True)
            args = ["dotnet", "test", project, "--configuration", "Release", "--no-build", "--no-restore",
                    "--logger", "trx;LogFilePrefix=tests", "--results-directory", raw, "--blame"]
            if coverage:
                args += ["/p:CollectCoverage=true", "/p:CoverletOutputFormat=cobertura%2copencover",
                         "/p:CoverletOutput=" + (raw / "coverage").as_posix() + "/", "/p:Include=" + include]
            step(args, f"test-{i:03d}")
            trxs = sorted(raw.rglob("*.trx"))
            if not trxs:
                errors.append(f"project-{i:03d}: missing TRX")
            for report in trxs:
                try:
                    outcomes.append(dict(report=report.relative_to(diag).as_posix(), **trx(report)))
                except (ValueError, TypeError, ET.ParseError, OSError) as exc:
                    errors.append(f"{report.name}: {exc}")
            if coverage:
                op = sorted(raw.rglob("*.opencover.xml"))
                cob = sorted(raw.rglob("*.cobertura.xml"))
                # Distinct project/TFM reports cannot silently replace each other.
                keys = lambda files, suffix: {p.relative_to(raw).as_posix().removesuffix(suffix) for p in files}
                if not op or keys(op, ".opencover.xml") != keys(cob, ".cobertura.xml"):
                    errors.append(f"project-{i:03d}: missing/mismatched OpenCover and Cobertura")
                raw_open.extend(op)
                for report in cob:
                    try:
                        document(report, "coverage")
                    except (ValueError, OSError, ET.ParseError) as exc:
                        errors.append(f"{report.name}: {exc}")
            # Preserve this project's raw evidence but do not start another project on failure.
            if errors:
                return outcomes, rows, risks, errors
    if coverage:
        if not raw_open:
            errors.append("No OpenCover data; coverage and CRAP cannot pass")
        else:
            risks, problems = method_risk(raw_open, assemblies, float(o["crap_ceiling"]))
            errors.extend(problems)
            if not errors and merge(root, diag, env, errors):
                try:
                    rows, problems = assembly_coverage(diag / "report/coverage/Cobertura.xml", assemblies,
                                                       float(o["line_threshold"]), float(o["branch_threshold"]))
                    errors.extend(problems)
                except (ValueError, TypeError, OSError, ET.ParseError) as exc:
                    errors.append("Merged Cobertura gate unavailable: " + str(exc))
    if not smoke and not outcomes:
        errors.append("No successful measured test execution")
    if not errors:
        for i, command in enumerate(commands):
            if not step(command, f"hook-{i:03d}"):
                break
    return outcomes, rows, risks, errors

def aggregate(workspace, o):
    return aggregate_quality(workspace, o, ("linux", "windows", "windows-smoke"), "dotnet-summary", ".NET CI diagnostics", config)

def main():
    o = {k[6:].lower(): v for k, v in os.environ.items() if k.startswith("INPUT_")}
    if o["operation"] == "validate":
        config(o)
        return 0
    workspace = Path(os.environ["GITHUB_WORKSPACE"]).resolve()
    if o["operation"] == "aggregate":
        return aggregate(workspace, o)
    require(o["operation"] == "run", "Unknown operation")
    diag = Path(tempfile.mkdtemp(prefix="dotnet-ci-", dir=workspace))
    output("diagnostics_dir", diag.name)
    with Path(os.environ["GITHUB_STATE"]).open("a", encoding="utf-8") as stream:
        stream.write(f"diagnostics_path={diag}\n")
    stage = o.get("stage", "unknown")
    try:
        root = Path(o["source_path"]).resolve()
        require(root.parent == workspace and re.fullmatch(r"shared-ci-[A-Za-z0-9]+", root.name), "Expected provider verified checkout")
        tests, rows, risks, errors = execute(root, diag, o)
    except (KeyError, ValueError, TypeError, OSError, ET.ParseError) as exc:
        tests, rows, risks, errors = [], [], [], [str(exc)]
    publish(diag / "report", stage, tests, rows, risks, errors, os.environ.get("GITHUB_STEP_SUMMARY"))
    return 1 if errors else 0

if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, TypeError, KeyError, OSError) as error:
        print("Provider .NET adapter failed: " + str(error).replace("\n", " ").replace("\r", " "), file=sys.stderr)
        sys.exit(1)
