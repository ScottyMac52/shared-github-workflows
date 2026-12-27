"""Node.js-specific TAP and LCOV readers using shared provider quality semantics."""
import html
import json
from pathlib import Path
import re
import sys

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"quality-common"))
from quality_support import require, count, number, safe_path, path_syntax

JS=(".js",".mjs",".cjs")
def tap(path):
    require(0<Path(path).stat().st_size<=256*1024*1024,"Missing or oversized TAP report")
    text=Path(path).read_text(encoding="utf-8",errors="strict")
    require(re.search(r"(?m)^TAP version 13\s*$",text),"Missing TAP version")
    values={}
    for name in ("tests","pass","fail","cancelled","skipped","todo"):
        matches=re.findall(r"(?m)^# "+name+r" ([0-9]+)\s*$",text)
        require(len(matches)==1,"Missing or ambiguous TAP summary: "+name)
        values[name]=count(matches[0])
    require(values["pass"]>0 and values["fail"]==values["cancelled"]==0,"No passing executed tests or failed/cancelled tests")
    require(values["tests"]==sum(values[k] for k in ("pass","fail","cancelled","skipped","todo")),"TAP counters inconsistent")
    return dict(executed=values["pass"],passed=values["pass"],failed=0,skipped=values["skipped"]+values["todo"])

def expected_sources(root,paths):
    result=set()
    for value in paths:
        path_syntax(value,None)
        candidate=root/value
        if candidate.is_dir():
            directory=safe_path(root,value,None,directory=True)
            for file in directory.rglob("*"):
                require(not file.is_symlink() and not (hasattr(file,"is_junction") and file.is_junction()),"Linked production tree forbidden")
                if file.is_file() and file.suffix.lower() in JS:
                    require(file.resolve().is_relative_to(root),"Escaping production source")
                    result.add(file.resolve())
        else:
            result.add(safe_path(root,value,JS))
    require(bool(result),"Coverage requires explicit production JS files")
    return result

def read_lcov(path,root,expected,line_min,branch_min):
    require(0<Path(path).stat().st_size<=256*1024*1024,"Missing or oversized LCOV")
    records={}; rec=None
    def finish():
        nonlocal rec
        require(rec is not None,"LCOV record terminator without source")
        counters=rec["counters"]
        require(set(counters)=={"LF","LH","BRF","BRH"},"Missing LCOV line/branch summaries")
        lines,branches=rec["lines"],rec["branches"]
        require(counters["LF"]==len(lines) and counters["LH"]==sum(v>0 for v in lines.values()),"LCOV line counters inconsistent")
        require(counters["BRF"]==len(branches) and counters["BRH"]==sum(v>0 for v in branches.values()),"LCOV branch counters inconsistent")
        require(rec["path"] not in records,"Duplicate LCOV source")
        records[rec["path"]]=counters
        rec=None
    with Path(path).open(encoding="utf-8",errors="strict") as stream:
        for raw in stream:
            line=raw.rstrip("\r\n")
            if not line or line.startswith("TN:"):
                continue
            if line=="end_of_record":
                finish();continue
            key,sep,value=line.partition(":")
            require(bool(sep),"Malformed LCOV record")
            if key=="SF":
                require(rec is None and bool(value),"Missing record terminator or source")
                source=(root/value).resolve()
                require(source in expected,"LCOV source outside configured production scope: "+value)
                rec=dict(path=source,counters={},lines={},branches={});continue
            require(rec is not None,"LCOV detail without source")
            if key in ("LF","LH","BRF","BRH"):
                require(key not in rec["counters"],"Duplicate LCOV summary")
                rec["counters"][key]=count(value)
            elif key=="DA":
                parts=value.split(",")
                require(len(parts) in (2,3),"Malformed LCOV line detail")
                line_no=count(parts[0]);hits=count(parts[1])
                require(line_no>0 and line_no not in rec["lines"],"Duplicate or invalid LCOV line")
                rec["lines"][line_no]=hits
            elif key=="BRDA":
                parts=value.split(",")
                require(len(parts)==4,"Malformed LCOV branch detail")
                identity=tuple(count(v) for v in parts[:3])
                require(identity[0]>0 and identity not in rec["branches"],"Duplicate or invalid LCOV branch")
                rec["branches"][identity]=0 if parts[3]=="-" else count(parts[3])
            elif key in ("FN","FNDA","FNF","FNH"):
                # Function metrics are not a Phase 1D requirement.
                continue
            else:raise ValueError("Unsupported LCOV field: "+key)
    require(rec is None,"Truncated LCOV record")
    require(set(records)==expected,"Missing measured production files: "+", ".join(sorted(p.relative_to(root).as_posix() for p in expected-set(records))))
    totals={k:sum(row[k] for row in records.values()) for k in ("LF","LH","BRF","BRH")}
    require(totals["LF"]>0,"No instrumented production lines")
    line=100*totals["LH"]/totals["LF"]
    branch=100*totals["BRH"]/totals["BRF"] if totals["BRF"] else 100.0
    errors=[]
    if line<line_min:errors.append(f"Line coverage {line:.4f}% below {line_min:g}%")
    if branch<branch_min:errors.append(f"Branch coverage {branch:.4f}% below {branch_min:g}%")
    return [dict(scope="production",line=line,branch=branch,has_branches=bool(totals["BRF"]),passed=not errors,
                 files=[dict(path=p.relative_to(root).as_posix(),**records[p]) for p in sorted(records)])],errors

def publish(directory,stage,tests,coverage,smoke,errors,summary=None):
    directory.mkdir(parents=True,exist_ok=True)
    result=dict(stage=stage,passed=not errors,tests=tests,coverage=coverage,methods=[],live_smoke=smoke,errors=errors)
    (directory/"quality.json").write_text(json.dumps(result,indent=2,allow_nan=False),encoding="utf-8")
    esc=lambda value:html.escape(str(value)).replace("|","&#124;").replace("\r"," ").replace("\n"," ")
    lines=[f"## Node.js quality: {esc(stage)} — {'PASS' if not errors else 'FAIL'}","",
           "| Test report | Executed | Passed | Failed | Skipped |","|---|---:|---:|---:|---:|"]
    lines += ["| "+" | ".join(esc(r[k]) for k in ("report","executed","passed","failed","skipped"))+" |" for r in tests]
    lines += ["","| Scope | Line % | Branch % | Gate |","|---|---:|---:|---|"]
    for row in coverage:
        branch=f'{row["branch"]:.2f}' if row["has_branches"] else "N/A (no branch points)"
        lines.append(f'| {esc(row["scope"])} | {row["line"]:.2f} | {branch} | {"PASS" if row["passed"] else "FAIL"} |')
    lines += ["","Live runner smoke: "+esc(smoke)]
    if errors:lines += ["","### Failures"]+["- "+esc(e) for e in errors[:100]]
    md="\n".join(lines)+"\n"
    (directory/"QualityGateSummary.md").write_text(md,encoding="utf-8")
    if summary:
        with Path(summary).open("a",encoding="utf-8") as stream:stream.write(md)
    rows="".join("<tr>"+"".join("<td>"+html.escape(str(v))+"</td>" for v in (f["path"],f["LH"],f["LF"],f["BRH"],f["BRF"]))+"</tr>" for r in coverage for f in r["files"])
    (directory/"index.html").write_text('<!doctype html><meta charset=utf-8><title>Node.js quality</title><style>body{font:15px system-ui;margin:2rem}table{border-collapse:collapse}td,th{border:1px solid #aaa;padding:.4rem}</style>'
        +f'<h1>Node.js quality: {html.escape(stage)}</h1><pre>{html.escape(md)}</pre><h2>Per-file coverage evidence</h2><table><tr><th>File</th><th>Lines hit</th><th>Lines found</th><th>Branches hit</th><th>Branches found</th></tr>{rows}</table>',encoding="utf-8")
