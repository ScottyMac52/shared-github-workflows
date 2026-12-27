import ast
import hashlib
import json
import tempfile
from pathlib import Path
import sys
import unittest

ACTION=Path(__file__).resolve().parents[1]/".github/actions/python-quality"
sys.path.insert(0,str(ACTION))
import python_adapter as adapter
import python_metrics as metrics

def summary(statements=2,lines=2,branches=2,covered=2):
    return dict(num_statements=statements,covered_lines=lines,num_branches=branches,covered_branches=covered,
                percent_statements_covered=100*lines/statements if statements else 100.0,
                percent_branches_covered=100*covered/branches if branches else 100.0)
def options(**updates):
    value=dict(source_commit="a"*40,artifact_prefix="python-ci",python_version="3.12",python_windows_version="3.12.10",
               dependency_extras='["dev"]',desktop_dependency_extras='["desktop","build"]',coverage_source_paths='["src"]',
               project_directory=".",coverage_required="true",line_threshold="80",branch_threshold="80",crap_ceiling="50",
               lint="true",format_check="true",type_check="true",build_wheel="true",browser_smoke="true",
               allow_persistent_desktop_build="false",test_marker="not browser",browser_marker="browser",validation_script="",
               desktop_script="",desktop_output_dir="dist/release",project_name="",desktop_zip_template="",windows_compiler_path="")
    value.update(updates);return value

class PythonQualityTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.root=Path(self.tmp.name).resolve()
        (self.root/"src").mkdir()
        (self.root/"src/example.py").write_text("def foo(x):\n    return x if x else 0\n",encoding="utf-8")
    def tearDown(self):
        self.tmp.cleanup()
    def data(self, totals=None, function=True, branch=True):
        totals=totals or summary()
        funcs={"foo":dict(start_line=1,summary=summary())} if function else {}
        report=dict(meta=dict(branch_coverage=branch),totals=totals,files={"src/example.py":dict(summary=totals,functions=funcs)})
        j=self.root/"coverage.json";j.write_text(json.dumps(report),encoding="utf-8")
        x=self.root/"coverage.xml"
        x.write_text(f'<coverage lines-valid="{totals["num_statements"]}" lines-covered="{totals["covered_lines"]}" branches-valid="{totals["num_branches"]}" branches-covered="{totals["covered_branches"]}"/>',encoding="utf-8")
        return j,x
    def check(self,totals=None,function=True,branch=True,complexity=2):
        j,x=self.data(totals,function,branch)
        return metrics.check_coverage(self.root,[self.root/"src"],j,x,80,80,50,lambda node:complexity)
    def test_config(self):
        self.assertEqual(adapter.config(options()),["src"])
        for patch in (dict(python_windows_version="3.13.1"),dict(line_threshold="nan"),dict(crap_ceiling="0"),
                      dict(test_marker="browser;whoami"),dict(dependency_extras='["dev] ; echo"]'),dict(coverage_source_paths='["../"]'),
                      dict(project_directory="../"),dict(browser_marker=""),dict(desktop_script="script.py")):
            with self.subTest(patch=patch),self.assertRaises(ValueError):adapter.config(options(**patch))
    def test_failed_lint_stops_later_checks_tests_and_metrics(self):
        calls=[]
        def fake(args,cwd,env,log):
            calls.append(log.stem)
            return log.stem!="ruff-lint"
        _,_,_,errors=adapter.execute(self.root,self.root/"diag",self.root/"temp",options(stage="linux"),fake,platform="posix")
        self.assertEqual(calls,["venv","verify-venv","install-dependencies","ruff-lint"])
        self.assertEqual(errors,["ruff-lint failed"])
    def test_coverage_and_crap_pass(self):
        rows,functions,errors=self.check()
        self.assertEqual(rows[0]["line"],100)
        self.assertEqual(functions[0]["crap"],2)
        self.assertEqual(errors,[])
    def test_line_and_branch_independent(self):
        _,_,errors=self.check(summary(statements=10,lines=7,branches=10,covered=10))
        self.assertTrue(any("Line coverage" in e for e in errors))
        _,_,errors=self.check(summary(statements=10,lines=10,branches=10,covered=7))
        self.assertTrue(any("Branch coverage" in e for e in errors))
    def test_crap_boundary(self):
        _,_,errors=self.check(complexity=50)
        self.assertEqual(errors,[])
        _,_,errors=self.check(complexity=51)
        self.assertTrue(any("CRAP" in e for e in errors))
    def test_missing_function(self):
        _,_,errors=self.check(function=False)
        self.assertTrue(any("missing function coverage" in e for e in errors))
    def test_branch_metadata_required(self):
        with self.assertRaises(ValueError):self.check(branch=False)
    def test_missing_file(self):
        (self.root/"src/missing.py").write_text("x=1",encoding="utf-8")
        _,_,errors=self.check()
        self.assertTrue(any("Missing coverage report" in e for e in errors))
    def test_xml_counter_mismatch(self):
        j,x=self.data();x.write_text('<coverage lines-valid="3" lines-covered="2" branches-valid="2" branches-covered="2"/>')
        with self.assertRaises(ValueError):metrics.check_coverage(self.root,[self.root/"src"],j,x,80,80,50,lambda node:2)
    def test_invalid_rates(self):
        for change in (dict(percent_statements_covered=99),dict(covered_lines=3),dict(percent_branches_covered=float("nan"))):
            with self.assertRaises(ValueError):metrics.rates({**summary(),**change})
    def test_junit_requires_measured_success(self):
        p=self.root/"tests.xml"
        p.write_text('<testsuites><testsuite tests="2" failures="0" errors="0" skipped="1"/></testsuites>')
        self.assertEqual(metrics.junit(p)["executed"],1)
        for fixture in ('<testsuite tests="1" failures="0" errors="0" skipped="1"/>','<testsuite tests="1" failures="1" errors="0" skipped="0"/>','<testsuite tests="0" failures="0" errors="0" skipped="0"/>'):
            p.write_text(fixture)
            with self.assertRaises(ValueError):metrics.junit(p)
    def test_exact_desktop_artifacts_and_checksums(self):
        src=self.root/"dist";src.mkdir()
        exact="bifrost_vector_setup_1.1.0.0.exe";portable="BIFROST-VECTOR-1.1.0.0-win-x64.zip"
        for name in (exact,portable):(src/name).write_bytes(b"test-only placeholder, not a real executable")
        (src/"SHA256SUMS.txt").write_text("\n".join(f"{adapter.sha256(src/n)}  {n}" for n in (exact,portable))+"\n")
        adapter.collect_desktop(src,self.root/"copy",exact,portable)
        self.assertEqual((self.root/"copy"/exact).read_bytes(),(src/exact).read_bytes())
        (src/exact).write_bytes(b"tampered")
        with self.assertRaises(ValueError):adapter.collect_desktop(src,self.root/"bad",exact,portable)
        (src/exact).rename(src/"old-Setup.exe")
        with self.assertRaises(ValueError):adapter.collect_desktop(src,self.root/"bad2",exact,portable)
    def test_explicit_paths_and_hooks(self):
        self.assertEqual(adapter.hook(Path("test.ps1"),Path("python.exe"),"windows")[0],"powershell.exe")
        self.assertEqual(adapter.hook(Path("test.py"),Path("isolated-python"),"linux")[0],Path("isolated-python"))
        with self.assertRaises(ValueError):adapter.hook(Path("run.sh"),Path("python.exe"),"windows")
    def test_summary_escapes_untrusted_content(self):
        error = "<script>bad</script> & | &lt;literal&gt;"
        report = self.root / "report"
        step_summary = self.root / "summary.md"
        metrics.publish(report, "linux", [], [], [], [error], summary=step_summary)
        page = (report / "index.html").read_text(encoding="utf-8")
        markdown = (report / "QualityGateSummary.md").read_text(encoding="utf-8")
        expected_html = "&lt;script&gt;bad&lt;/script&gt; &amp; | &amp;lt;literal&amp;gt;"
        expected_markdown = expected_html.replace(" | ", " &#124; ")
        self.assertIn(expected_html, page)
        self.assertNotIn("<script>bad", page)
        self.assertNotIn("&amp;lt;script", page)
        self.assertIn(expected_markdown, markdown)
        self.assertNotIn("<script>bad", markdown)
        self.assertEqual(step_summary.read_text(encoding="utf-8"), markdown)
        data = json.loads((report / "quality.json").read_text(encoding="utf-8"))
        self.assertFalse(data["passed"])
        self.assertEqual(data["errors"], [error])

if __name__=="__main__":
    unittest.main()
