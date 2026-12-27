'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),YAML=require('yaml');
const root=path.resolve(__dirname,'../..');
const load=p=>{const d=YAML.parseDocument(fs.readFileSync(path.join(root,p),'utf8'),{version:'1.2',uniqueKeys:true});assert.equal(d.errors.length,0,d.errors.map(e=>e.message).join('\n'));return d.toJS();};
const expr=s=>'$'+'{{ '+s+' }}';
test('v1 Python declares exactly the typed contract and defaults',()=>{
  const c=JSON.parse(fs.readFileSync(path.join(root,'contracts/v1.json'),'utf8')),spec=c.workflows['v1-python-ci.yml'],w=load('.github/workflows/v1-python-ci.yml');
  const defs=Object.assign({},...spec.sets.map(s=>c.inputSets[s]),spec.inputs),actual=w.on.workflow_call.inputs;
  assert.deepEqual(Object.keys(actual).sort(),Object.keys(defs).sort());
  for(const [k,v] of Object.entries(defs)){assert.equal(actual[k].type,v.type,k);assert.equal(actual[k].required,v.required,k);if(Object.hasOwn(v,'default'))assert.equal(actual[k].default,v.default,k);}
  assert.deepEqual(Object.keys(w.on),['workflow_call']);assert.deepEqual(w.permissions,{contents:'read'});
  assert.deepEqual(Object.keys(w.on.workflow_call.outputs),spec.outputs);assert.ok(!w.on.workflow_call.secrets);
  for(const [k,v] of Object.entries({line_threshold:80,branch_threshold:80,crap_ceiling:50,python_version:'3.12',python_windows_version:'3.12.10',allow_persistent_desktop_build:false,allow_release_runners:false}))assert.equal(actual[k].default,v);
});
test('Python shares Phase 1A source and gate and reuses the extracted quality helper with .NET',()=>{
  const w=load('.github/workflows/v1-python-ci.yml'),q=w.jobs.quality,d=load('.github/workflows/v1-dotnet-ci.yml');
  assert.match(w.jobs.plan.uses,/v1-ci-plan\.yml@[a-f0-9]{40}$/);assert.equal(w.jobs.plan.with.hosted_smoke,expr('inputs.browser_smoke'));
  assert.deepEqual(q.needs,['config','plan']);assert.equal(q.if,expr('needs.plan.outputs.source_commit == inputs.source_commit'));
  assert.equal(q['runs-on'],expr('matrix.runner'));assert.equal(q.strategy['fail-fast'],true);
  assert.equal(q.steps[0].with.source_object,expr('needs.plan.outputs.source_object'));assert.equal(q.steps[0].with.operation,'checkout');
  const win=q.steps.find(s=>s.id==='portable');assert.match(win.uses,/portable-python@[a-f0-9]{40}$/);assert.equal(win.if,expr("runner.os == 'Windows'"));
  const py=q.steps.find(s=>s.id==='python');assert.equal(py.with.python_path,expr('steps.portable.outputs.python_path'));assert.equal(py.with.runner_environment,expr('runner.environment'));
  assert.equal(py.uses.split('@')[1],d.jobs.config.steps.find(s=>s.with?.operation==='validate').uses.split('@')[1]);assert.equal(win.uses.split('@')[1],py.uses.split('@')[1]);
  assert.match(w.jobs.gate.uses,/v1-quality-gate\.yml@[a-f0-9]{40}$/);assert.deepEqual(w.jobs.gate.needs,JSON.parse(w.jobs.gate.with.required_stages));assert.equal(w.jobs.gate.with.stage_results,expr('toJSON(needs)'));
});
test('Manual validation runs only on hosted Linux and Windows without releases or persistent runner access',()=>{
  const w=load('.github/workflows/validate-v1-python.yml'),i=w.jobs.integration;
  assert.deepEqual(Object.keys(w.on),['workflow_dispatch']);assert.deepEqual(w.jobs['provider-tests'].strategy.matrix.os,['ubuntu-latest','windows-latest']);
  assert.equal(i.uses,'./.github/workflows/v1-python-ci.yml');assert.equal(i.with.linux_runner,'["ubuntu-latest"]');assert.equal(i.with.windows_runner,'["windows-latest"]');
  assert.equal(i.with.allow_release_runners,false);assert.equal(i.with.allow_persistent_desktop_build,false);assert.equal(i.with.browser_smoke,true);assert.ok(!i.with.desktop_script);
});
