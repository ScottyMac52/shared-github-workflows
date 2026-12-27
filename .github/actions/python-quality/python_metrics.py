"""Python-specific coverage.py and Radon evaluation, sharing provider threshold/CRAP semantics."""
import ast
import html
import json
from pathlib import Path
import sys
import tokenize
import xml.etree.ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "quality-common"))
from quality_support import require, number, count, document, crap_score

def counter(summary, key):
    value = summary[key]
    require(type(value) is int and value >= 0, "Invalid coverage counter: " + key)
    return value

def rates(summary):
    statements = counter(summary, "num_statements")
    lines = counter(summary, "covered_lines")
    branches = counter(summary, "num_branches")
    covered_branches = counter(summary, "covered_branches")
    require(lines <= statements and covered_branches <= branches, "Coverage counters inconsistent")
    line = lines * 100 / statements if statements else 100.0
    branch = covered_branches * 100 / branches if branches else 100.0
    for key, actual in (("percent_statements_covered", line), ("percent_branches_covered", branch)):
        require(abs(number(summary[key], 0, 100) - actual) < 1e-7, "Coverage percentage/counter mismatch: " + key)
    return statements, lines, branches, covered_branches

def function_score(path, entry, ceiling, complexity_fn):
    regions, errors, rows = {}, [], []
    for name, region in entry["functions"].items():
        if name:
            line = region["start_line"]
            require(type(line) is int and line > 0 and line not in regions, "Invalid or duplicate function start line")
            regions[line] = (name, region)
    with tokenize.open(path) as source:
        tree = ast.parse(source.read(), filename=str(path))
    for node in ast.walk(tree):
        if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        if node.lineno not in regions:
            errors.append(f"{path.name}:{node.lineno}: missing function coverage for {node.name}")
            continue
        name, region = regions[node.lineno]
        complexity = complexity_fn(node)
        require(type(complexity) is int and complexity >= 1, "Invalid function complexity")
        statements, lines, _, _ = rates(region["summary"])
        coverage = 100 * lines / statements if statements else 0.0
        score = crap_score(complexity, coverage)
        rows.append(dict(file=str(path), line_number=node.lineno, function=name, complexity=complexity, line=coverage, crap=score))
        if score > ceiling:
            errors.append(f"{path.name}:{node.lineno} {name}: CRAP {score:.4f} exceeds {ceiling:g}")
    return rows, errors

def check_coverage(root, roots, json_path, xml_path, line_min, branch_min, ceiling, complexity_fn):
    root = root.resolve()
    require(0 < json_path.stat().st_size <= 256 * 1024 * 1024, "Missing or oversized JSON coverage")
    report = json.loads(json_path.read_text(encoding="utf-8"))
    require(report["meta"]["branch_coverage"] is True, "Branch coverage data required")
    expected = set()
    for directory in roots:
        require(directory.is_dir() and directory.resolve().is_relative_to(root), "Invalid production source root")
        for path in directory.rglob("*.py"):
            require(path.is_file() and not path.is_symlink() and path.resolve().is_relative_to(root), "Unsafe production source file")
            expected.add(path.resolve())
    require(bool(expected), "No production Python source files")
    files = {}
    for name, data in report["files"].items():
        path = (root / name).resolve()
        require(path not in files and path.is_relative_to(root), "Duplicate or escaping coverage file path")
        files[path] = data
    errors, rows, functions = [], [], []
    sums = [0, 0, 0, 0]
    for path in sorted(expected):
        if path not in files:
            errors.append("Missing coverage report: " + path.relative_to(root).as_posix())
            continue
        try:
            values = rates(files[path]["summary"])
            sums = [a+b for a,b in zip(sums, values)]
            measures, failures = function_score(path, files[path], ceiling, complexity_fn)
            for row in measures:
                row["file"] = path.relative_to(root).as_posix()
            functions.extend(measures)
            errors.extend(failures)
        except (ValueError, KeyError, TypeError, OSError, SyntaxError) as exc:
            errors.append(path.relative_to(root).as_posix() + ": " + str(exc))
    if set(files) - expected:
        errors.append("Coverage contains files outside the explicit production source scope")
    require(tuple(sums) == rates(report["totals"]), "Aggregate coverage counters do not match production scope")
    doc = document(xml_path, "coverage")
    xml_counts = tuple(count(doc.get(k)) for k in ("lines-valid", "lines-covered", "branches-valid", "branches-covered"))
    require(xml_counts == tuple(sums), "XML and JSON coverage counters differ")
    statements, lines, branches, covered_branches = sums
    require(statements > 0, "Coverage contains no executable statements")
    line = 100 * lines / statements
    branch = 100 * covered_branches / branches if branches else 100.0
    passed = line >= line_min and branch >= branch_min
    rows.append(dict(scope="production", line=line, branch=branch, has_branches=bool(branches), passed=passed))
    if line < line_min:
        errors.append(f"Line coverage {line:.4f}% below {line_min:g}%")
    if branch < branch_min:
        errors.append(f"Branch coverage {branch:.4f}% below {branch_min:g}%")
    if not functions:
        errors.append("No measured production function metrics")
    return rows, sorted(functions, key=lambda row: (-row["crap"],row["file"],row["line_number"])), errors

def junit(path):
    root = document(path, "testsuites") if _root_name(path) == "testsuites" else document(path, "testsuite")
    suites = [s for s in root.iter("testsuite") if not s.findall("./testsuite")]
    require(bool(suites), "Missing JUnit suites")
    values = {k: sum(count(s.get(k)) for s in suites) for k in ("tests", "failures", "errors", "skipped")}
    executed = values["tests"] - values["skipped"]
    require(executed > 0 and values["failures"] == 0 and values["errors"] == 0, "No successful executed tests or failed tests")
    require(not list(root.iter("failure")) and not list(root.iter("error")), "JUnit contains failed/incomplete tests")
    return dict(executed=executed, passed=executed, failed=values["failures"]+values["errors"], skipped=values["skipped"])

def _root_name(path):
    # Read root through the same bounded and entity-safe parser, accepting only the two legal JUnit roots.
    require(0 < Path(path).stat().st_size <= 256 * 1024 * 1024, "Missing or oversized JUnit XML")
    data = Path(path).read_bytes()
    require(0 < len(data) <= 256 * 1024 * 1024 and b"<!DOCTYPE" not in data.replace(b"\x00",b"").upper() and b"<!ENTITY" not in data.replace(b"\x00",b"").upper(), "Unsafe JUnit XML")
    return ET.fromstring(data).tag.rsplit("}",1)[-1]

def _summary_text(value):
    return str(value).replace("\r", " ").replace("\n", " ")

def _markdown_cell(value):
    return html.escape(_summary_text(value)).replace("|", "&#124;")

def _format_summary(stage, tests, coverage, functions, errors, esc):
    md=[f"## Python quality: {esc(stage)} — {'PASS' if not errors else 'FAIL'}","",
        "| Test report | Executed | Passed | Failed |","|---|---:|---:|---:|"]
    md += ["| "+" | ".join(esc(r[k]) for k in ("report","executed","passed","failed"))+" |" for r in tests]
    md += ["","| Scope | Line % | Branch % | Gate |","|---|---:|---:|---|"]
    for r in coverage:
        branch = f'{r["branch"]:.2f}' if r["has_branches"] else "N/A (no branches)"
        md.append(f'| {esc(r["scope"])} | {r["line"]:.2f} | {branch} | {"PASS" if r["passed"] else "FAIL"} |')
    md += ["", f"Measured functions: {len(functions)}. CRAP = complexity² × (1 − line coverage fraction)³ + complexity.",
           "| File/function | CRAP |","|---|---:|"]
    md += [f'| {esc(r["file"])}:{r["line_number"]} {esc(r["function"])} | {r["crap"]:.4f} |' for r in functions[:20]]
    md += ["","### Failures"]+["- "+esc(e) for e in errors[:100]] if errors else []
    return "\n".join(md)+"\n"

def publish(directory, stage, tests, coverage, functions, errors, summary=None):
    directory.mkdir(parents=True, exist_ok=True)
    data = dict(stage=stage, passed=not errors, tests=tests, coverage=coverage, methods=functions, errors=errors)
    (directory / "quality.json").write_text(json.dumps(data, indent=2, allow_nan=False), encoding="utf-8")
    markdown = _format_summary(stage, tests, coverage, functions, errors, _markdown_cell)
    # HTML is a separate output context: escape raw summary text exactly once.
    html_summary = html.escape(_format_summary(stage, tests, coverage, functions, errors, _summary_text))
    (directory/"QualityGateSummary.md").write_text(markdown,encoding="utf-8")
    if summary:
        with Path(summary).open("a",encoding="utf-8") as stream:stream.write(markdown)
    rows = "".join("<tr>"+"".join("<td>"+html.escape(str(v))+"</td>" for v in (r["file"],r["line_number"],r["function"],r["complexity"],f'{r["line"]:.2f}',f'{r["crap"]:.4f}'))+"</tr>" for r in functions)
    (directory/"index.html").write_text('<!doctype html><meta charset=utf-8><title>Python quality</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}th,td{border:1px solid #aaa;padding:.5rem}</style>'
        f'<h1>Python quality: {html.escape(stage)}</h1><pre>{html_summary}</pre><h2>Function CRAP</h2><table><tr><th>File</th><th>Line</th><th>Function</th><th>Complexity</th><th>Coverage %</th><th>CRAP</th></tr>{rows}</table>',encoding="utf-8")

def main():
    from radon.visitors import ComplexityVisitor
    config=json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    root=Path(config["root"])
    out=Path(config["output"])
    try:
        rows, methods, errors=check_coverage(root,[root / p for p in config["roots"]],Path(config["json"]),Path(config["xml"]),config["line"],config["branch"],config["crap"],
                                             lambda node:int(ComplexityVisitor.from_ast(node).functions[0].complexity))
    except (ValueError,KeyError,TypeError,OSError,ET.ParseError,SyntaxError,IndexError) as exc:
        rows,methods,errors=[],[],[str(exc)]
    out.write_text(json.dumps(dict(coverage=rows,methods=methods,errors=errors),allow_nan=False),encoding="utf-8")
    return 1 if errors else 0

if __name__=="__main__":
    sys.exit(main())
