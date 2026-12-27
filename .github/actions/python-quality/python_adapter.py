"""Provider Python CI; fixed command profiles, isolated venv and controlled Windows acceptance."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import tomllib
import xml.etree.ElementTree as ET

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"quality-common"))
from quality_support import require, number, boolean, list_paths, safe_path, path_syntax, child_env, invoke, output, aggregate
from python_metrics import junit, publish

HERE=Path(__file__).resolve().parent
VERSION=r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))?"
HOOK=(".py",".ps1",".sh")
def extras(value):
    values=json.loads(value)
    require(isinstance(values,list) and len(values)<=32 and all(isinstance(x,str) and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*",x) for x in values),"Invalid dependency extras")
    require(len(set(x.lower() for x in values))==len(values),"Duplicate dependency extras")
    return values

def config(o):
    require(re.fullmatch(r"(?:[a-f0-9]{40}|[a-f0-9]{64})",o["source_commit"]) and not re.fullmatch("0+",o["source_commit"]),"Invalid source commit")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,39}",o["artifact_prefix"]),"Invalid artifact prefix")
    require(re.fullmatch(r"3\.(?:1[1-9]|[2-9]\d)(?:\.\d+)?",o["python_version"]),"Unsupported Python version")
    require(re.fullmatch(r"3\.(?:1[1-9]|[2-9]\d)\.(?:0|[1-9]\d*)",o["python_windows_version"]),"Exact Windows Python patch required")
    require(o["python_windows_version"].split(".")[:2]==o["python_version"].split(".")[:2],"Windows and Linux Python minor mismatch")
    if len(o["python_version"].split("."))==3:
        require(o["python_version"]==o["python_windows_version"],"Python patch mismatch")
    for name in ("dependency_extras","desktop_dependency_extras"):
        extras(o[name])
    if o["project_directory"]!=".":path_syntax(o["project_directory"],None)
    roots=list_paths(o["coverage_source_paths"],None,boolean(o["coverage_required"]))
    number(o["line_threshold"],0,100);number(o["branch_threshold"],0,100);number(o["crap_ceiling"],1,100000)
    for name in ("lint","format_check","type_check","build_wheel","browser_smoke","allow_persistent_desktop_build"):
        boolean(o[name])
    for name in ("test_marker","browser_marker"):
        value=o[name]
        require(len(value)<=256 and (not value or re.fullmatch(r"[A-Za-z0-9_ ()]+",value)),"Invalid pytest marker expression")
    require(not boolean(o["browser_smoke"]) or bool(o["browser_marker"]),"Browser marker required")
    if o["validation_script"]:
        path_syntax(o["validation_script"],HOOK)
        require(not o["validation_script"].lower().endswith(".sh"),"Cross-platform validation hook cannot be bash")
    if o["desktop_script"]:
        path_syntax(o["desktop_script"],(".ps1",))
        path_syntax(o["desktop_output_dir"],None)
        require(0<len(o["project_name"])<=120 and bool(o["project_name"].strip()),"Desktop project display name required")
        pat=o["desktop_zip_template"]
        require(not pat or (pat.count("<version>")==1 and re.fullmatch(r"[A-Za-z0-9_.-]+(?:<version>)[A-Za-z0-9_.-]*\.zip",pat)),"Invalid portable ZIP name template")
    return roots

def hook(script, python, stage):
    if script.suffix.lower()==".py":
        return [python,script]
    if script.suffix.lower()==".ps1":
        shell="powershell.exe" if stage!="linux" else "pwsh"
        return [shell,"-NoLogo","-NoProfile","-NonInteractive","-ExecutionPolicy","RemoteSigned","-File",script] if stage!="linux" else [shell,"-NoLogo","-NoProfile","-NonInteractive","-File",script]
    require(stage=="linux","Bash hook only supported on Linux")
    return ["bash","--noprofile","--norc",script]

def sha256(path):
    with path.open("rb") as stream:return hashlib.file_digest(stream,"sha256").hexdigest()

def desktop_names(root,o,env):
    ref=os.environ.get("GITHUB_REF","")
    if ref.startswith("refs/tags/"):
        require(ref.startswith("refs/tags/v"),"Version tag required")
        version=ref[len("refs/tags/v"):]
    else:
        data=tomllib.loads((root/"pyproject.toml").read_text(encoding="utf-8"))
        version=data["project"]["version"]
    require(isinstance(version,str) and re.fullmatch(VERSION,version),"Invalid desktop candidate version")
    # Use the one canonical provider implementation, not a Python reimplementation.
    node=env["PROVIDER_NODE_EXECUTABLE"]
    library=HERE.parents[2]/"contracts/installer-naming.cjs"
    result=subprocess.run([node,"-e","const n=require(process.argv[1]);process.stdout.write(n.installerFilename(process.argv[2],process.argv[3]));",
                           str(library),o["project_name"],version],check=False,capture_output=True,text=True,env=env)
    require(result.returncode==0 and re.fullmatch(r"[a-z0-9_]+_setup_[0-9.]+\.exe",result.stdout),"Canonical installer naming failed")
    name=result.stdout
    zip_name=o["desktop_zip_template"].replace("<version>",version) if o["desktop_zip_template"] else ""
    return version,name,zip_name

def collect_desktop(source,target,installer,expected_zip=""):
    require(source.is_dir() and not source.is_symlink(),"Missing or linked desktop output directory")
    items=list(source.iterdir())
    require(all(p.is_file() and not p.is_symlink() for p in items),"Desktop output must contain only regular files")
    names={p.name for p in items}
    zips=[p.name for p in items if p.suffix.lower()==".zip"]
    require(len(zips)==1 and (not expected_zip or zips[0]==expected_zip) and names=={installer,zips[0],"SHA256SUMS.txt"},
            "Desktop output must contain exact canonical installer, portable ZIP and checksum manifest")
    target.mkdir(parents=True,exist_ok=False)
    for item in items:
        require(item.stat().st_size>0,"Empty desktop asset")
        shutil.copyfile(item,target/item.name)
    manifest=(target/"SHA256SUMS.txt").read_text(encoding="ascii").splitlines()
    expected=sorted(f"{sha256(target/name)}  {name}" for name in (installer,zips[0]))
    require(sorted(manifest)==expected,"Desktop asset hashes do not match exact checksum manifest")

def execute(root,diag,temp,o,run=invoke,platform=None):
    sources=config(o)
    stage=o["stage"]
    platform=platform or os.name
    require(stage in ("linux","windows","windows-smoke") and (stage=="linux")== (platform!="nt"),"Runner OS / stage mismatch")
    browser=stage=="windows-smoke"
    require(not browser or boolean(o["browser_smoke"]),"Unexpected browser smoke stage")
    cover=boolean(o["coverage_required"]) and not browser
    if cover:
        for p in sources:safe_path(root,p,None,directory=True)
    validation=safe_path(root,o["validation_script"],HOOK) if o["validation_script"] and not browser else None
    desktop=safe_path(root,o["desktop_script"],(".ps1",)) if stage=="windows" and o["desktop_script"] else None
    env=child_env(root,diag,stage,o["source_commit"])
    for key in ("PYTHONPATH","PYTHONHOME","VIRTUAL_ENV","INNO_SETUP_ISCC","RELEASE_VERSION","SETUP_FILENAME"):
        env.pop(key,None)
    env.update(PIP_NO_CACHE_DIR="1",PIP_DISABLE_PIP_VERSION_CHECK="1",PYTHONNOUSERSITE="1",PLAYWRIGHT_BROWSERS_PATH=str(temp/"chromium"))
    # Python action entrypoint supplies the exact embedded Node executable.
    env["PROVIDER_NODE_EXECUTABLE"]=os.environ.get("PROVIDER_NODE_EXECUTABLE","")
    tests,rows,methods,errors=[],[],[],[]
    venv=temp/"venv"
    python=venv/("Scripts/python.exe" if platform=="nt" else "bin/python")
    def step(args,label):
        ok=run(args,root,env,diag/"logs"/(label+".log"))
        if not ok:errors.append(label+" failed")
        return ok
    if not step([sys.executable,"-I","-m","venv",venv],"venv"):
        return tests,rows,methods,errors
    env["PATH"]=str(python.parent)+os.pathsep+env.get("PATH","")
    env["VIRTUAL_ENV"]=str(venv)
    if not step([python,"-I","-c","import sys; assert sys.prefix != sys.base_prefix"],"verify-venv"):
        return tests,rows,methods,errors
    dep=extras(o["dependency_extras"])
    editable="."+("["+ ",".join(dep)+"]" if dep else "")
    if not step([python,"-m","pip","install","-e",editable],"install-dependencies"):
        return tests,rows,methods,errors
    if not browser:
        for enabled,cmd,label in ((o["lint"],["ruff","check","."],"ruff-lint"),(o["format_check"],["ruff","format","--check","."],"ruff-format"),(o["type_check"],["mypy"],"mypy")):
            if boolean(enabled) and not step([python,"-m"]+cmd,label):
                return tests,rows,methods,errors
    if cover and not step([python,"-m","pip","install","radon==6.0.1"],"install-radon"):
        return tests,rows,methods,errors
    if browser and not step([python,"-m","playwright","install","chromium"],"install-chromium"):
        return tests,rows,methods,errors
    raw=diag/"raw";raw.mkdir(parents=True,exist_ok=True)
    report=raw/"tests.xml"
    args=[python,"-m","pytest","--junitxml="+str(report)]
    marker=o["browser_marker"] if browser else o["test_marker"]
    if marker:args += ["-m",marker]
    if cover:
        args += ["--cov="+p for p in sources]+["--cov-branch","--cov-report=term-missing","--cov-report=json:"+str(raw/"coverage.json"),"--cov-report=xml:"+str(raw/"coverage.xml")]
    step(args,"pytest-browser" if browser else "pytest")
    try:tests.append(dict(report="raw/tests.xml",**junit(report)))
    except (ValueError,TypeError,OSError,ET.ParseError) as exc:errors.append("JUnit gate unavailable: "+str(exc))
    # Preserve the failing test's raw logs/reports; skip expensive metrics, validation and packaging.
    if errors:
        return tests,rows,methods,errors
    if cover:
        metric_output=raw/"metrics.json"
        metric_config=temp/"metrics-config.json"
        metric_config.write_text(json.dumps(dict(root=str(root),roots=sources,json=str(raw/"coverage.json"),xml=str(raw/"coverage.xml"),
            output=str(metric_output),line=float(o["line_threshold"]),branch=float(o["branch_threshold"]),crap=float(o["crap_ceiling"]))),encoding="utf-8")
        step([python,HERE/"python_metrics.py",metric_config],"coverage-crap")
        try:
            metrics=json.loads(metric_output.read_text(encoding="utf-8"))
            rows,methods=metrics["coverage"],metrics["methods"]
            errors.extend(metrics["errors"])
            require(bool(rows) and bool(methods),"Missing coverage/function metrics")
        except (ValueError,KeyError,TypeError,OSError) as exc:errors.append("Quality metrics unavailable: "+str(exc))
    if not browser and not errors:
        if validation and not step(hook(validation,python,stage),"validation"):
            return tests,rows,methods,errors
        if boolean(o["build_wheel"]):
            wheel=diag/"wheel";wheel.mkdir(exist_ok=True)
            if step([python,"-m","pip","wheel","--no-deps","--wheel-dir",wheel,"."],"wheel"):
                if not any(p.is_file() and p.stat().st_size>0 for p in wheel.glob("*.whl")):errors.append("Wheel output missing")
        if desktop and not errors:
            try:
                runner_environment=o["runner_environment"]
                require(runner_environment in ("github-hosted","self-hosted"),"Unknown Windows runner environment")
                hosted=runner_environment=="github-hosted"
                require(hosted or boolean(o["allow_persistent_desktop_build"]),"Persistent desktop build not authorized")
                version,name,zip_name=desktop_names(root,o,env)
                env.update(RELEASE_VERSION=version,SETUP_FILENAME=name,CI_DESKTOP_MODE="hosted-test" if hosted else "build-only")
                if not hosted and o["windows_compiler_path"]:
                    compiler=Path(o["windows_compiler_path"])
                    require(compiler.is_absolute() and compiler.is_file() and compiler.name.lower()=="iscc.exe","Invalid configured Inno Setup compiler")
                    env["INNO_SETUP_ISCC"]=str(compiler)
                dep=extras(o["desktop_dependency_extras"])
                if dep and not step([python,"-m","pip","install","-e",".["+ ",".join(dep)+"]"],"desktop-dependencies"):
                    return tests,rows,methods,errors
                args=hook(desktop,python,stage)+(["-TestInstaller"] if hosted else [])
                if step(args,"desktop-acceptance"):
                    output_dir=safe_path(root,o["desktop_output_dir"],None,directory=True)
                    collect_desktop(output_dir,diag/"desktop",name,zip_name)
            except (ValueError,KeyError,TypeError,OSError,subprocess.SubprocessError) as exc:
                errors.append('Desktop acceptance: '+str(exc))
    return tests,rows,methods,errors

def main():
    o={k[6:].lower():v for k,v in os.environ.items() if k.startswith("INPUT_")}
    if o["operation"]=="validate":
        config(o);return 0
    workspace=Path(os.environ["GITHUB_WORKSPACE"]).resolve()
    if o["operation"]=="aggregate":
        return aggregate(workspace,o,("linux","windows","windows-smoke"),"python-summary","Python CI diagnostics",config)
    require(o["operation"]=="run","Unknown operation")
    diag=Path(tempfile.mkdtemp(prefix="python-ci-",dir=workspace))
    temp=Path(tempfile.mkdtemp(prefix="python-venv-",dir=os.environ["RUNNER_TEMP"]))
    output("diagnostics_dir",diag.name)
    with Path(os.environ["GITHUB_STATE"]).open("a",encoding="utf-8") as state:
        state.write(f"diagnostics_path={diag}\nvenv_path={temp}\n")
    stage=o.get("stage","unknown")
    try:
        root=Path(o["source_path"]).resolve()
        require(root.parent==workspace and re.fullmatch(r"shared-ci-[A-Za-z0-9]+",root.name),"Expected provider verified checkout")
        if o["project_directory"]!=".":root=safe_path(root,o["project_directory"],None,directory=True)
        wanted=o["python_windows_version"] if os.name=="nt" else o["python_version"]
        current=".".join(map(str,sys.version_info[:len(wanted.split("."))]))
        require(current==wanted,"Runner Python runtime version mismatch")
        require(os.name!="nt" or sys.maxsize>2**32,"Windows x64 interpreter required")
        tests,rows,methods,errors=execute(root,diag,temp,o)
    except (ValueError,KeyError,TypeError,OSError,ET.ParseError,subprocess.SubprocessError) as exc:
        tests,rows,methods,errors=[],[],[],[str(exc)]
    publish(diag/"report",stage,tests,rows,methods,errors,os.environ.get("GITHUB_STEP_SUMMARY"))
    return 1 if errors else 0

if __name__=="__main__":
    try:sys.exit(main())
    except (ValueError,KeyError,TypeError,OSError) as exc:
        print("Python adapter failed: "+str(exc).replace("\r"," ").replace("\n"," "),file=sys.stderr)
        sys.exit(1)
