import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

HERE=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(HERE/".github/actions/node-quality"))
from node_adapter import config, live_smoke_decision, execute, environment
from node_metrics import tap, expected_sources, read_lcov

def options(**kwargs):
    contract=json.loads((HERE/"contracts/v1.json").read_text())
    spec=contract["workflows"]["v1-node-ci.yml"]
    fields={}
    for name in spec["sets"]:fields.update(contract["inputSets"][name])
    fields.update(spec["inputs"])
    o={k: str(v["default"]).lower() if isinstance(v.get("default"),bool) else str(v.get("default","")) for k,v in fields.items()}
    o.update(source_commit="a"*40,stage="linux",runner_environment="github-hosted",trusted_runner="false",tag_candidate="false",runner_name="runner-1")
    o.update(kwargs);return o

TAP="TAP version 13\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n"
LCOV="SF:src/calc.js\nDA:1,1\nDA:2,0\nLF:2\nLH:1\nBRDA:1,0,0,1\nBRDA:1,0,1,0\nBRF:2\nBRH:1\nend_of_record\n"

class NodeQuality(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name).resolve()
        (self.root/"src").mkdir()
        (self.root/"src/calc.js").write_text("export const x=1;\n")
    def report(self,body,name="report"):
        p=self.root/name;p.write_text(body,encoding="utf-8");return p
    def test_config_defaults(self):
        config(options())
    def test_config_rejects_unsafe_or_inconsistent_profiles(self):
        for changes in (dict(node_version="20"),dict(node_version="22.12"),dict(test_profile="shell"),
                        dict(install_mode="npm install"),dict(live_smoke_script="scripts/check.js"),
                        dict(coverage_source_paths='["../"]'),dict(project_directory="../other"),
                        dict(npm_install_scripts="true"),dict(npm_test_report_path="test.xml"),
                        dict(test_profile="npm-test",npm_test_report_path="test.xml",coverage_required="true")):
            with self.subTest(changes=changes),self.assertRaises(ValueError):config(options(**changes))
    def test_tap_accepts_success(self):
        self.assertEqual(tap(self.report(TAP))["passed"],1)
    def test_tap_fails_missing_cancelled_skipped_duplicate(self):
        for body in ("",TAP.replace("# pass 1","# pass 0").replace("# cancelled 0","# cancelled 1"),
                     TAP.replace("# pass 1","# pass 0").replace("# skipped 0","# skipped 1"),TAP+"# pass 1\n",
                     TAP.replace("# fail 0","# fail 1")):
            with self.subTest(body=body),self.assertRaises(ValueError):tap(self.report(body))
    def test_lcov_independent_gates(self):
        scope=expected_sources(self.root,["src"])
        p=self.report(LCOV)
        rows,errors=read_lcov(p,self.root,scope,80,40)
        self.assertEqual((rows[0]["line"],rows[0]["branch"]),(50,50))
        self.assertEqual(len(errors),1);self.assertIn("Line",errors[0])
        _,errors=read_lcov(p,self.root,scope,40,80)
        self.assertEqual(len(errors),1);self.assertIn("Branch",errors[0])
        self.assertFalse(read_lcov(p,self.root,scope,50,50)[1])
    def test_lcov_invalid_or_missing_evidence(self):
        scope=expected_sources(self.root,["src"])
        for body in (LCOV.replace("LH:1","LH:2"),LCOV.replace("BRF:2",""),LCOV.replace("src/calc.js","other.js"),
                     LCOV.replace("end_of_record",""),LCOV+LCOV):
            with self.subTest(body=body),self.assertRaises(ValueError):read_lcov(self.report(body),self.root,scope,0,0)
        (self.root/"src/other.js").write_text("export const y=2;")
        with self.assertRaises(ValueError):read_lcov(self.report(LCOV),self.root,expected_sources(self.root,["src"]),0,0)
    def test_smoke_routing(self):
        o=options(live_smoke_script="scripts/live.js",allow_live_smoke="true")
        self.assertFalse(live_smoke_decision(o,"push","refs/heads/main"))
        o.update(runner_environment="self-hosted",trusted_runner="true")
        self.assertTrue(live_smoke_decision(o,"push","refs/heads/main"))
        self.assertTrue(live_smoke_decision(o,"workflow_dispatch","refs/heads/main"))
        self.assertFalse(live_smoke_decision(o,"pull_request","refs/pull/1/merge"))
        self.assertFalse(live_smoke_decision(o,"workflow_dispatch","refs/heads/dev"))
        self.assertFalse(live_smoke_decision(o,"push","refs/tags/v1.0.0"))
        o.update(tag_candidate="true",allow_release_runners="true")
        self.assertTrue(live_smoke_decision(o,"push","refs/tags/v1.0.0"))
        o["trusted_runner"]="false"
        with self.assertRaises(ValueError):live_smoke_decision(o,"push","refs/heads/main")
    def test_npm_configuration_is_isolated_and_uses_distinct_files(self):
        diag=self.root/"diag";diag.mkdir()
        temp=self.root/"tools";temp.mkdir()
        inherited={"NPM_CONFIG_USERCONFIG":"inherited-user","NPM_CONFIG_GLOBALCONFIG":"inherited-global",
                   "NPM_CONFIG_REGISTRY":"https://example.invalid/","NODE_AUTH_TOKEN":"test-secret",
                   "NODE_OPTIONS":"--require=untrusted.js","NODE_V8_COVERAGE":"inherited-coverage"}
        with patch.dict(os.environ,inherited):
            env=environment(self.root,diag,temp,options())
        user=Path(env["NPM_CONFIG_USERCONFIG"])
        global_config=Path(env["NPM_CONFIG_GLOBALCONFIG"])
        self.assertNotEqual(user.resolve(),global_config.resolve())
        self.assertEqual(user.parent,temp)
        self.assertEqual(global_config.parent,temp)
        self.assertEqual(user.read_bytes(),b"")
        self.assertEqual(global_config.read_bytes(),b"")
        self.assertEqual(Path(env["NPM_CONFIG_CACHE"]),temp/"cache")
        for key in ("NPM_CONFIG_REGISTRY","NODE_AUTH_TOKEN","NODE_OPTIONS","NODE_V8_COVERAGE"):
            self.assertNotIn(key,env)

    def test_missing_npm_test_and_failed_test_command(self):
        node=self.report("","node.exe" if os.name=="nt" else "node")
        diag=self.root/"diag";diag.mkdir()
        temp=self.root/"tools";temp.mkdir()
        (self.root/"node_modules/npm/bin").mkdir(parents=True)
        self.report("","node_modules/npm/bin/npm-cli.js")
        self.report('{"scripts":{}}',"package.json")
        with patch.dict(os.environ,{"GITHUB_EVENT_NAME":"push","GITHUB_REF":"refs/heads/main"}), \
             patch("node_adapter.shutil.which",return_value=str(node)),patch("node_adapter.subprocess.check_output",return_value="v22.13.0"):
            with self.assertRaisesRegex(ValueError,"scripts.test"):execute(self.root,diag,temp,options(test_profile="npm-test"))
            (diag/"raw").rmdir()
            with patch("node_adapter.invoke",side_effect=lambda args,cwd,env,log:(log.write_text(TAP),False)[1]):
                _,_,_,errors=execute(self.root,diag,temp,options())
                self.assertIn("Node test command failed",errors)

if __name__=="__main__":unittest.main()
