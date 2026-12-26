"""Read-only, fail-closed .NET quality/reporting primitives (Python standard library)."""
import html
import json
import math
from pathlib import Path
import xml.etree.ElementTree as ET

def require(condition, message):
    if not condition:
        raise ValueError(message)

def document(path, tag):
    path = Path(path)
    require(0 < path.stat().st_size <= 256 * 1024 * 1024, "Missing or oversized report")
    data = path.read_bytes()
    plain = data.replace(b"\x00", b"").upper()
    require(b"<!DOCTYPE" not in plain and b"<!ENTITY" not in plain, "DTD/entities are forbidden")
    root = ET.fromstring(data)
    for node in root.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    require(root.tag == tag, f"Expected {tag} XML")
    return root

def number(value, low, high):
    n = float(value)
    require(math.isfinite(n) and low <= n <= high, "Invalid numeric metric")
    return n

def count(value):
    require(isinstance(value, str) and value.isascii() and value.isdecimal(), "Invalid counter")
    return int(value)

def trx(path):
    root = document(path, "TestRun")
    counters = root.find("./ResultSummary/Counters")
    require(counters is not None, "Missing TRX counters")
    row = {k: count(counters.get(k)) for k in ("total", "executed", "passed", "failed")}
    require(row["executed"] > 0 and row["passed"] == row["executed"] and row["failed"] == 0
            and row["executed"] <= row["total"], "No successful executed tests or incomplete/failed run")
    for result in root.findall("./Results/UnitTestResult"):
        require(result.get("outcome") in ("Passed", "NotExecuted", "Skipped"), "Incomplete/failed test result")
    return row

def assembly_coverage(path, assemblies, line_min, branch_min):
    root = document(path, "coverage")
    rows, errors = [], []
    for assembly in assemblies:
        packages = [p for p in root.findall("./packages/package") if p.get("name") == assembly]
        if len(packages) != 1:
            errors.append(f"{assembly}: expected exactly one measured coverage package; found {len(packages)}")
            continue
        try:
            p = packages[0]
            lines = p.findall("./classes/class/lines/line")
            require(bool(lines), "No instrumented lines")
            for line in lines:
                count(line.get("number"))
                count(line.get("hits"))
                require(line.get("branch", "false").lower() in ("true", "false"), "Invalid branch flag")
            line_rate = number(p.get("line-rate"), 0, 1) * 100
            branch_rate = number(p.get("branch-rate"), 0, 1) * 100
            branches = any(line.get("branch", "false").lower() == "true" for line in lines)
            branch_rate = branch_rate if branches else 100
            passed = line_rate >= line_min and branch_rate >= branch_min
            rows.append(dict(assembly=assembly, line=line_rate, branch=branch_rate, has_branches=branches, passed=passed))
            if not passed:
                errors.append(f"{assembly}: requires {line_min:g}% line and {branch_min:g}% branch")
        except (ValueError, TypeError) as exc:
            errors.append(f"{assembly}: {exc}")
    return rows, errors

def method_risk(paths, assemblies, ceiling):
    rows, errors, seen = [], [], set()
    for path in paths:
        try:
            root = document(path, "CoverageSession")
            measured = 0
            for module in root.findall("./Modules/Module"):
                assembly = module.findtext("ModuleName")
                if assembly not in assemblies:
                    continue
                for cls in module.findall("./Classes/Class"):
                    for method in cls.findall("./Methods/Method"):
                        name = method.findtext("Name")
                        require(bool(name), "Missing method name")
                        complexity = count(method.get("cyclomaticComplexity"))
                        require(complexity >= 1, "Invalid complexity")
                        coverage = number(method.get("sequenceCoverage"), 0, 100)
                        score = complexity ** 2 * (1 - coverage / 100) ** 3 + complexity
                        rows.append(dict(assembly=assembly, method=name, class_name=cls.findtext("FullName", ""),
                                         complexity=complexity, line=coverage, crap=score, report=path.name))
                        measured += 1
                        seen.add(assembly)
                        if score > ceiling:
                            errors.append(f"{assembly}: {name} CRAP {score:.4f} exceeds {ceiling:g}")
            require(measured > 0, "No expected method metrics in OpenCover report")
        except (ValueError, TypeError, OSError, ET.ParseError) as exc:
            errors.append(f"{path.name}: {exc}")
    errors.extend(f"{assembly}: missing OpenCover method metrics" for assembly in assemblies if assembly not in seen)
    return sorted(rows, key=lambda r: (-r["crap"], r["assembly"], r["method"])), errors

def cell(value):
    return html.escape(str(value)).replace("|", "&#124;").replace("\r", " ").replace("\n", " ")

def publish(directory, stage, tests, coverage, methods, errors, summary=None):
    directory.mkdir(parents=True, exist_ok=True)
    data = dict(stage=stage, passed=not errors, tests=tests, coverage=coverage, methods=methods, errors=errors)
    (directory / "quality.json").write_text(json.dumps(data, indent=2, allow_nan=False), encoding="utf-8")
    md = [f"## .NET quality: {cell(stage)} — {'PASS' if not errors else 'FAIL'}", "",
          "| Test report | Executed | Passed | Failed |", "|---|---:|---:|---:|"]
    for row in tests:
        md.append("| " + " | ".join(cell(row[k]) for k in ("report", "executed", "passed", "failed")) + " |")
    md += ["", "| Assembly | Line % | Branch % | Gate |", "|---|---:|---:|---|"]
    for row in coverage:
        branch = f'{row["branch"]:.2f}' if row["has_branches"] else "N/A (no branch points)"
        md.append(f'| {cell(row["assembly"])} | {row["line"]:.2f} | {branch} | {"PASS" if row["passed"] else "FAIL"} |')
    md += ["", "Method CRAP = complexity² × (1 − method coverage fraction)³ + complexity.",
           f"Measured methods: {len(methods)}.", "", "| Assembly | Method | CRAP |", "|---|---|---:|"]
    md += [f'| {cell(r["assembly"])} | {cell(r["method"])} | {r["crap"]:.4f} |' for r in methods[:20]]
    if errors:
        md += ["", "### Failures"] + ["- " + cell(e) for e in errors[:100]]
    markdown = "\n".join(md) + "\n"
    (directory / "QualityGateSummary.md").write_text(markdown, encoding="utf-8")
    if summary:
        with Path(summary).open("a", encoding="utf-8") as stream:
            stream.write(markdown)
    def table(headers, rows):
        def tr(values, tag):
            return "<tr>" + "".join(f"<{tag}>{html.escape(str(v))}</{tag}>" for v in values) + "</tr>"
        return "<table><thead>" + tr(headers, "th") + "</thead><tbody>" + "".join(tr(r, "td") for r in rows) + "</tbody></table>"
    tests_html = table(["Run", "Executed", "Passed", "Failed"], [[r["report"], r["executed"], r["passed"], r["failed"]] for r in tests])
    coverage_html = table(["Assembly", "Line %", "Branch %", "Pass"], [[r["assembly"], f'{r["line"]:.2f}', f'{r["branch"]:.2f}' if r["has_branches"] else "N/A", r["passed"]] for r in coverage])
    methods_html = table(["Assembly", "Class", "Method", "Complexity", "Line %", "CRAP", "Report"],
                         [[r["assembly"], r["class_name"], r["method"], r["complexity"], f'{r["line"]:.2f}', f'{r["crap"]:.4f}', r["report"]] for r in methods])
    link = '<p><a href="coverage/index.html">Detailed coverage</a></p>' if (directory / "coverage/index.html").is_file() else ""
    (directory / "index.html").write_text(
        '<!doctype html><html lang="en"><meta charset="utf-8"><title>.NET quality</title>'
        '<style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse;width:100%}th,td{padding:.4rem;border:1px solid #aaa;text-align:left;overflow-wrap:anywhere} th{background:#eee}</style>'
        f'<h1>{html.escape(stage)} — {"PASS" if not errors else "FAIL"}</h1>{link}<h2>Test results</h2>{tests_html}'
        f'<h2>Assembly gates</h2>{coverage_html}<h2>Method CRAP, highest first</h2>{methods_html}<h2>Failures</h2><ul>'
        + "".join("<li>" + html.escape(e) + "</li>" for e in errors) + "</ul></html>", encoding="utf-8")
