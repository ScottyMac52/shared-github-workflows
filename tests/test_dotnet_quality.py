import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ACTION = Path(__file__).resolve().parents[1] / ".github/actions/dotnet-quality"
sys.path.insert(0, str(ACTION))
import adapter
import quality

GOOD_TRX = '<TestRun xmlns="urn:test"><ResultSummary><Counters total="2" executed="2" passed="2" failed="0"/></ResultSummary><Results><UnitTestResult outcome="Passed"/></Results></TestRun>'
def cobertura(line="0.8", branch="0.8", branch_flag="true", name="Example"):
    return f'<coverage><packages><package name="{name}" line-rate="{line}" branch-rate="{branch}"><classes><class><lines><line number="1" hits="1" branch="{branch_flag}"/></lines></class></classes></package></packages></coverage>'
def opencover(coverage="100", complexity="50", name="Example"):
    return f'<CoverageSession><Modules><Module><ModuleName>{name}</ModuleName><Classes><Class><FullName>Type</FullName><Methods><Method cyclomaticComplexity="{complexity}" sequenceCoverage="{coverage}"><Name>Method</Name></Method></Methods></Class></Classes></Module></Modules></CoverageSession>'
def options(**overrides):
    defaults = dict(source_commit="a"*40, artifact_prefix="dotnet-ci", dotnet_version="10.0.x", linux_tests="true",
                    windows_tests="false", coverage_required="true", coverage_os="linux", test_projects='["Tests.csproj"]',
                    windows_test_projects="[]", build_projects="[]", windows_build_projects="[]", presentation_project="",
                    validation_script="", windows_validation_script="", smoke_script="", verify_format="true",
                    line_threshold="80", branch_threshold="80", crap_ceiling="50", coverage_include="[Example]*", stage="linux")
    defaults.update(overrides)
    return defaults

class DotnetQualityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name).resolve()
    def tearDown(self):
        self.tmp.cleanup()
    def write(self, name, content):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return path
    def test_literal_filters(self):
        self.assertEqual(adapter.includes("[Example]*%2c[Other.Core]*")[0], ["Example", "Other.Core"])
        for bad in ("[*]*", "[Example]*;x", "[Example]*,[example]*", ""):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                adapter.includes(bad)
    def test_path_validation(self):
        for value in ("../a.csproj", "/a.csproj", "x\\a.csproj", "x/../a.csproj", "a.csproj;echo", "a.sln"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                adapter.path_syntax(value, adapter.PROJECT)
        self.assertEqual(adapter.path_syntax("src/Project Name.sln", adapter.BUILD), "src/Project Name.sln")
    def test_config_stage_thresholds(self):
        for overrides in (dict(linux_tests="false"), dict(coverage_os="windows"), dict(line_threshold="nan"),
                          dict(crap_ceiling="0"), dict(artifact_prefix="*"), dict(dotnet_version="10.0.x;cmd"),
                          dict(windows_tests="true", validation_script="validate.sh")):
            with self.subTest(overrides=overrides), self.assertRaises(ValueError):
                adapter.config(options(**overrides))
    def test_trx_nonzero_executed(self):
        self.assertEqual(quality.trx(self.write("test.trx", GOOD_TRX))["executed"], 2)
        for content in (GOOD_TRX.replace('executed="2"', 'executed="0"'), GOOD_TRX.replace('failed="0"', 'failed="1"'),
                        GOOD_TRX.replace('outcome="Passed"', 'outcome="Aborted"'), '<TestRun/>'):
            with self.assertRaises(ValueError):
                quality.trx(self.write("test.trx", content))
    def test_no_aggregate_hiding_weak_assembly(self):
        xml = cobertura(line="1", name="Strong").replace("</packages>", cobertura(line="0.79", name="Weak").split("<packages>")[1].split("</packages>")[0] + "</packages>")
        rows, errors = quality.assembly_coverage(self.write("coverage.xml", xml), ["Strong", "Weak"], 80, 80)
        self.assertEqual([r["passed"] for r in rows], [True, False])
        self.assertTrue(errors)
    def test_independent_branch_gate_and_missing_assembly(self):
        rows, errors = quality.assembly_coverage(self.write("coverage.xml", cobertura(branch="0.79")), ["Example", "Missing"], 80, 80)
        self.assertFalse(rows[0]["passed"])
        self.assertEqual(len(errors), 2)
    def test_branchless_assembly(self):
        rows, errors = quality.assembly_coverage(self.write("coverage.xml", cobertura(branch="0", branch_flag="false")), ["Example"], 80, 80)
        self.assertEqual(rows[0]["branch"], 100)
        self.assertFalse(errors)
    def test_malformed_coverage(self):
        for content in (cobertura(line="nan"), cobertura().replace('<line number="1" hits="1" branch="true"/>', '')):
            rows, errors = quality.assembly_coverage(self.write("coverage.xml", content), ["Example"], 80, 80)
            self.assertTrue(errors)
    def test_crap_exact_boundary(self):
        p = self.write("test.opencover.xml", opencover())
        rows, errors = quality.method_risk([p], ["Example"], 50)
        self.assertEqual(rows[0]["crap"], 50)
        self.assertFalse(errors)
        p = self.write("test.opencover.xml", opencover(coverage="99"))
        rows, errors = quality.method_risk([p], ["Example"], 50)
        self.assertGreater(rows[0]["crap"], 50)
        self.assertTrue(errors)
    def test_open_cover_missing_or_invalid(self):
        for content in (opencover(name="Other"), opencover(complexity="0"), opencover(coverage="NaN")):
            rows, errors = quality.method_risk([self.write("a.opencover.xml", content)], ["Example"], 50)
            self.assertTrue(errors)
    def test_xml_entities_rejected(self):
        with self.assertRaises(ValueError):
            quality.document(self.write("bad.xml", '<!DOCTYPE coverage [<!ENTITY x "hi">]><coverage>&x;</coverage>'), "coverage")
    def test_reportgenerator_cobertura_declaration_is_removed_without_resolution(self):
        declaration = '<!DOCTYPE coverage SYSTEM "http://cobertura.sourceforge.net/xml/coverage-04.dtd">'
        prolog = '<?xml version="1.0" encoding="utf-8"?>'
        for newline in ("\n", "\r\n"):
            for bom in (b"", b"\xef\xbb\xbf"):
                for rate, expected in (("1", True), ("0.79", False)):
                    with self.subTest(newline=newline, bom=bom, rate=rate):
                        p = self.root / "Cobertura.xml"
                        p.write_bytes(bom + newline.join((prolog, declaration, cobertura(line=rate))).encode("utf-8"))
                        rows, errors = quality.assembly_coverage(p, ["Example"], 80, 80)
                        self.assertEqual(rows[0]["passed"], expected)
                        self.assertEqual(bool(errors), not expected)
                        with self.assertRaises(ValueError):
                            quality.document(p, "coverage")

    def test_cobertura_rejects_other_dtds_and_entities(self):
        allowed = '<!DOCTYPE coverage SYSTEM "http://cobertura.sourceforge.net/xml/coverage-04.dtd">'
        for declaration in (
            '<!DOCTYPE coverage SYSTEM "file:///secret">',
            '<!DOCTYPE coverage SYSTEM "https://example.invalid/coverage.dtd">',
            '<!DOCTYPE coverage SYSTEM "http://cobertura.sourceforge.net/xml/coverage-04.dtd" [<!ENTITY x "bad">]>',
            '<!DOCTYPE coverage [<!ENTITY x SYSTEM "file:///secret">]>',
            allowed + '\n<!DOCTYPE coverage SYSTEM "file:///secret">',
            allowed + '\n<!ENTITY x "bad">',
        ):
            with self.subTest(declaration=declaration), self.assertRaises(ValueError):
                quality.assembly_coverage(self.write("Cobertura.xml", declaration + "\n" + cobertura()), ["Example"], 80, 80)

    def test_multiple_projects_separate_reports_and_gate(self):
        self.write("Tests.csproj", "<Project/>")
        self.write("Other.csproj", "<Project/>")
        diag = self.root / "diag"
        calls = []
        def fake(args, cwd, env, log):
            calls.append(args)
            if args[1] == "test":
                raw = Path(args[args.index("--results-directory")+1])
                (raw / "tests.trx").write_text(GOOD_TRX)
                (raw / "coverage.opencover.xml").write_text(opencover())
                (raw / "coverage.cobertura.xml").write_text(cobertura())
            return True
        def merge(root, diag, env, errors):
            path = diag / "report/coverage/Cobertura.xml"
            path.parent.mkdir(parents=True)
            path.write_text(cobertura())
            return True
        tests, rows, risks, errors = adapter.execute(self.root, diag, options(test_projects='["Tests.csproj","Other.csproj"]'), fake, merge, platform="posix")
        self.assertFalse(errors)
        self.assertEqual(len(tests), 2)
        self.assertEqual(len(risks), 2)
        self.assertEqual(len([a for a in calls if a[1]=="test"]), 2)
    def test_build_failure_prevents_stale_test(self):
        self.write("Tests.csproj", "<Project/>")
        calls = []
        def fake(args, cwd, env, log):
            calls.append(args[1])
            return args[1] != "build"
        tests, _, _, errors = adapter.execute(self.root, self.root/"diag", options(), fake, platform="posix")
        self.assertNotIn("test", calls)
        self.assertTrue(errors)
    def test_failed_restore_format_or_compile_stops_later_projects(self):
        self.write("Tests.csproj", "<Project/>")
        self.write("Other.csproj", "<Project/>")
        for failing in ("restore", "format", "build"):
            with self.subTest(failing=failing):
                calls = []
                def fake(args, cwd, env, log):
                    calls.append(args[1])
                    return args[1] != failing
                _, _, _, errors = adapter.execute(self.root, self.root/"diag", options(test_projects='["Tests.csproj","Other.csproj"]'), fake, platform="posix")
                self.assertEqual(calls, ["restore","format","build"][:["restore","format","build"].index(failing)+1])
                self.assertTrue(errors)
    def test_failed_test_preserves_raw_logs_and_stops_later_tests_and_merge(self):
        self.write("Tests.csproj", "<Project/>")
        self.write("Other.csproj", "<Project/>")
        calls = []
        def fake(args, cwd, env, log):
            calls.append(args[1])
            return args[1] != "test"
        def no_merge(*args):
            self.fail("Coverage aggregation must not run after test failure")
        _, _, _, errors = adapter.execute(self.root, self.root/"diag", options(test_projects='["Tests.csproj","Other.csproj"]'), fake, no_merge, platform="posix")
        self.assertEqual(calls.count("test"), 1)
        self.assertTrue(errors)
    def test_missing_coverage_reports_fail(self):
        self.write("Tests.csproj", "<Project/>")
        def fake(args, cwd, env, log):
            if args[1] == "test":
                Path(args[args.index("--results-directory")+1], "test.trx").write_text(GOOD_TRX)
            return True
        tests, rows, risks, errors = adapter.execute(self.root, self.root/"diag", options(), fake, platform="posix")
        self.assertTrue(tests)
        self.assertTrue(any("OpenCover" in e for e in errors))
    def test_hook_is_fixed_argv_and_no_tokens(self):
        for stage in ("windows", "windows-smoke"):
            self.assertEqual(adapter.hook(Path("script.ps1"), stage),
                             ["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", Path("script.ps1")])
        self.assertEqual(adapter.hook(Path("script.ps1"), "linux"),
                         ["pwsh", "-NoLogo", "-NoProfile", "-NonInteractive", "-File", Path("script.ps1")])
        with self.assertRaises(ValueError):
            adapter.hook(Path("script.sh"), "windows")
        with patch.dict(os.environ, {"GITHUB_TOKEN":"secret","ACTIONS_RUNTIME_TOKEN":"secret","INPUT_TOKEN":"secret"}):
            env = adapter.child_env(self.root, self.root, "linux", "a"*40)
            self.assertNotIn("GITHUB_TOKEN", env)
            self.assertNotIn("ACTIONS_RUNTIME_TOKEN", env)
            self.assertNotIn("INPUT_TOKEN", env)
    def test_hook_launch_and_exit_failure_are_logged(self):
        from contextlib import redirect_stdout
        import io
        for command, expected in (([sys.executable, "-c", "raise SystemExit(17)"], "exit code 17"),
                                  ([str(self.root / "missing-executable")], "could not launch")):
            with self.subTest(command=command), redirect_stdout(io.StringIO()) as console:
                log = self.root / "logs/hook-000.log"
                self.assertFalse(adapter.invoke(command, self.root, os.environ.copy(), log))
                self.assertIn(expected, console.getvalue())
                self.assertTrue(log.is_file())

    def test_report_escapes_untrusted_content(self):
        quality.publish(self.root / "report", "linux", [], [], [], ["<script>alert(1)</script>"])
        text = (self.root/"report/index.html").read_text()
        self.assertNotIn("<script>alert", text)
        self.assertIn("&lt;script&gt;", text)
        self.assertFalse(json.loads((self.root/"report/quality.json").read_text())["passed"])
    def test_manifest_tampering(self):
        import hashlib
        payload = self.write("report/quality.json", "{}")
        manifest = dict(schema=1, commit="a"*40, runId="1", attempt="2",
                        files=[dict(path="report/quality.json", size=2, sha256=hashlib.sha256(b"{}").hexdigest())])
        self.write("shared-ci-manifest.json", json.dumps(manifest))
        adapter.verified_manifest(self.root, "a"*40, "1", "2")
        payload.write_text("changed")
        with self.assertRaises(ValueError):
            adapter.verified_manifest(self.root, "a"*40, "1", "2")

if __name__ == "__main__":
    unittest.main()
