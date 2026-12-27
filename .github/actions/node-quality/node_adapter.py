"""Provider Node CI: bounded profiles, strict report validation, trusted runner smoke."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent/"quality-common"))
sys.path.insert(0,str(HERE.parent/"python-quality"))
from quality_support import require,number,boolean,list_paths,safe_path,path_syntax,child_env,invoke,output,aggregate
from python_metrics import junit
from node_metrics import JS,tap,expected_sources,read_lcov,publish

def config(o):
    require(re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}",o["source_commit"]) and not re.fullmatch("0+",o["source_commit"]),"Invalid source commit")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,39}",o["artifact_prefix"]),"Invalid artifact prefix")
    require(re.fullmatch(r"(?:2[2-9]|[3-9]\d)(?:\.(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))?)?",o["node_version"]),"Node 22.13+ required")
    v=tuple(map(int,o["node_version"].split(".")))
    require(len(v)==1 or v[:2]>=(22,13),"Node 22.13+ required")
    require(o["install_mode"] in ("none","npm-ci"),"Invalid install mode")
    require(o["test_profile"] in ("node-test","npm-test"),"Invalid test profile")
    for key in ("coverage_required","npm_install_scripts","allow_live_smoke","allow_release_runners"):boolean(o[key])
    require(not boolean(o["npm_install_scripts"]) or o["install_mode"]=="npm-ci","Install scripts require npm-ci")
    if o["project_directory"]!=".":path_syntax(o["project_directory"],None)
    list_paths(o["coverage_source_paths"],None,boolean(o["coverage_required"]))
    number(o["line_threshold"],0,100);number(o["branch_threshold"],0,100)
    if o["live_smoke_script"]:
        path_syntax(o["live_smoke_script"],JS)
        require(boolean(o["allow_live_smoke"]),"Live smoke requires explicit opt-in")
    for key,suffix in (("npm_test_report_path",(".xml",)),("npm_coverage_report_path",(".info",".lcov"))):
        if o[key]:
            path_syntax(o[key],suffix)
            require(o["test_profile"]=="npm-test","Custom reports require npm-test")
    require(not o["npm_coverage_report_path"] or (o["npm_test_report_path"] and boolean(o["coverage_required"])),"Custom LCOV requires custom JUnit and enabled coverage")
    require(not (o["npm_test_report_path"] and boolean(o["coverage_required"])) or o["npm_coverage_report_path"],"Coverage-enabled custom npm profile requires LCOV")

def live_smoke_decision(o,event,ref):
    require(o["runner_environment"] in ("github-hosted","self-hosted"),"Unknown runner environment")
    if o["runner_environment"]=="self-hosted":
        require(boolean(o["trusted_runner"]),"Refusing untrusted self-hosted execution")
    return bool(o["live_smoke_script"]) and boolean(o["allow_live_smoke"]) and o["runner_environment"]=="self-hosted" and (
        (event in ("push","workflow_dispatch") and ref=="refs/heads/"+o["default_branch"]) or
        (event=="push" and ref.startswith("refs/tags/") and boolean(o["allow_release_runners"]) and boolean(o["tag_candidate"])))

def npm_cli(node):
    options=(node.parent/"node_modules/npm/bin/npm-cli.js",node.parent.parent/"lib/node_modules/npm/bin/npm-cli.js")
    cli=next((p for p in options if p.is_file()),None)
    require(cli is not None,"npm CLI missing from selected Node distribution")
    return [node,cli]

def environment(root,diag,temp,o):
    env=child_env(root,diag,o["stage"],o["source_commit"])
    for k in list(env):
        if k.upper().startswith("NPM_CONFIG_") or k.upper() in ("NODE_OPTIONS","NODE_PATH","NODE_V8_COVERAGE","NODE_AUTH_TOKEN","NPM_TOKEN"):
            del env[k]
    # npm rejects loading the same configuration path as both user and global.
    user_config=temp/"user.npmrc";global_config=temp/"global.npmrc"
    user_config.touch();global_config.touch()
    env.update(NPM_CONFIG_CACHE=str(temp/"cache"),NPM_CONFIG_USERCONFIG=str(user_config),NPM_CONFIG_GLOBALCONFIG=str(global_config),
               NPM_CONFIG_AUDIT="false",NPM_CONFIG_FUND="false")
    return env

def execute(root,diag,temp,o):
    config(o)
    smoke_allowed=live_smoke_decision(o,os.environ["GITHUB_EVENT_NAME"],os.environ["GITHUB_REF"])
    tests,rows,errors=[],[],[]
    smoke="skipped (not configured)" if not o["live_smoke_script"] else "skipped (not a trusted self-hosted main/tag job)"
    env=environment(root,diag,temp,o)
    node=Path(shutil.which("node.exe" if os.name=="nt" else "node") or "")
    require(node.is_file(),"Node runtime missing")
    node=node.resolve()
    version=subprocess.check_output([str(node),"--version"],cwd=root,env=env,text=True).strip()
    require(re.fullmatch(r"v\d+\.\d+\.\d+",version),"Unknown Node runtime")
    actual=tuple(map(int,version[1:].split(".")));wanted=tuple(map(int,o["node_version"].split(".")))
    require(actual>=(22,13,0) and actual[:len(wanted)]==wanted,"Node runtime version mismatch")
    require(o["stage"] in ("linux","windows"),"Invalid Node stage")
    raw=diag/"raw";raw.mkdir()
    profile=o["test_profile"];coverage=boolean(o["coverage_required"])
    custom=bool(o["npm_test_report_path"])
    npm=npm_cli(node) if profile=="npm-test" or o["install_mode"]=="npm-ci" else []
    if npm:
        package=json.loads(safe_path(root,"package.json",(".json",)).read_text(encoding="utf-8"))
        if profile=="npm-test":
            script=package.get("scripts",{}).get("test")
            require(isinstance(script,str) and bool(script.strip()),"npm-test requires package.json scripts.test")
            require(custom or script.strip()=="node --test","Custom npm test requires a fresh JUnit report")
    expected=expected_sources(root,list_paths(o["coverage_source_paths"],None,True)) if coverage else set()
    if o["install_mode"]=="npm-ci":
        lock=next((p for p in ("npm-shrinkwrap.json","package-lock.json") if (root/p).is_file()),None)
        require(lock is not None,"npm-ci requires a committed lockfile")
        safe_path(root,lock,(".json",))
        args=npm+["ci","--no-audit","--no-fund"]
        args+=["--ignore-scripts"] if not boolean(o["npm_install_scripts"]) else []
        if not invoke(args,root,env,raw/"install.log"):return tests,rows,smoke,["npm ci failed"]
    # Do not accept stale, checked-in or installation-generated reports.
    if custom:
        for key in ("npm_test_report_path","npm_coverage_report_path"):
            if o[key]:
                target=root/o[key]
                require(not target.exists() and not target.is_symlink(),"Custom report must not exist before tests")
    log=raw/"tests.tap"
    lcov=raw/"coverage.info"
    if custom:
        args=npm+["test"]
    else:
        args=[node,"--test"] if profile=="node-test" else npm+["test","--"]
        args+=["--test-reporter=tap","--test-reporter-destination=stdout"]
        if coverage:
            includes=[p.relative_to(root).as_posix() for p in sorted(expected)]
            require(len("".join(includes))+len(includes)*32<=16000,"Coverage scope too large; configure a custom npm LCOV profile")
            args+=["--experimental-test-coverage","--test-reporter=lcov","--test-reporter-destination="+str(lcov)]
            args+=["--test-coverage-include="+p for p in includes]
    if not invoke(args,root,env,log):errors.append("Node test command failed")
    try:
        if custom:
            report=safe_path(root,o["npm_test_report_path"],(".xml",))
            shutil.copyfile(report,raw/"junit.xml")
            metrics=junit(raw/"junit.xml")
        else:metrics=tap(log)
        tests.append(dict(report="JUnit" if custom else "TAP",**metrics))
    except (ValueError,KeyError,TypeError,OSError,ET.ParseError) as exc:errors.append("Test report: "+str(exc))
    if coverage:
        try:
            if custom:shutil.copyfile(safe_path(root,o["npm_coverage_report_path"],(".info",".lcov")),lcov)
            rows,coverage_errors=read_lcov(lcov,root,expected,number(o["line_threshold"],0,100),number(o["branch_threshold"],0,100))
            errors.extend(coverage_errors)
        except (ValueError,KeyError,TypeError,OSError) as exc:errors.append("Coverage report: "+str(exc))
    if smoke_allowed and not errors:
        runner=o["runner_name"]
        require(bool(runner) and "\n" not in runner and "\r" not in runner,"Missing runner name")
        script=safe_path(root,o["live_smoke_script"],JS)
        env["EXPECTED_RUNNER_NAME"]=runner
        smoke="passed" if invoke([node,script],root,env,raw/"live-smoke.log") else "failed"
        if smoke=="failed":errors.append("Live runner smoke failed")
    elif smoke_allowed:smoke="skipped (quality failure)"
    return tests,rows,smoke,errors

def main():
    o={k[6:].lower():v for k,v in os.environ.items() if k.startswith("INPUT_")}
    if o["operation"]=="validate":config(o);return 0
    workspace=Path(os.environ["GITHUB_WORKSPACE"]).resolve()
    if o["operation"]=="aggregate":
        return aggregate(workspace,o,("linux","windows"),"node-summary","Node.js CI diagnostics",config)
    require(o["operation"]=="run","Unknown operation")
    diag=Path(tempfile.mkdtemp(prefix="node-ci-",dir=workspace))
    temp=Path(tempfile.mkdtemp(prefix="node-tools-",dir=os.environ["RUNNER_TEMP"]))
    output("diagnostics_dir",diag.name)
    with Path(os.environ["GITHUB_STATE"]).open("a",encoding="utf-8") as state:state.write(f"diagnostics_path={diag}\ntools_path={temp}\n")
    stage=o.get("stage","unknown")
    try:
        root=Path(o["source_path"]).resolve()
        require(root.parent==workspace and re.fullmatch(r"shared-ci-[A-Za-z0-9]+",root.name),"Expected provider verified checkout")
        if o["project_directory"]!=".":root=safe_path(root,o["project_directory"],None,directory=True)
        tests,rows,smoke,errors=execute(root,diag,temp,o)
    except (ValueError,KeyError,TypeError,OSError,ET.ParseError,subprocess.SubprocessError) as exc:
        tests,rows,smoke,errors=[],[],"not run",[str(exc)]
    publish(diag/"report",stage,tests,rows,smoke,errors,os.environ.get("GITHUB_STEP_SUMMARY"))
    return 1 if errors else 0

if __name__=="__main__":
    try:sys.exit(main())
    except (ValueError,KeyError,TypeError,OSError) as exc:
        print("Node adapter failed: "+str(exc).replace("\r"," ").replace("\n"," "),file=sys.stderr)
        sys.exit(1)
