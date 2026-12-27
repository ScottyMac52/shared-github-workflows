'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),YAML=require('yaml');
const root=path.resolve(__dirname,'../..');
const load=p=>{const d=YAML.parseDocument(fs.readFileSync(path.join(root,p),'utf8'),{version:'1.2',uniqueKeys:true});assert.equal(d.errors.length,0,d.errors.map(e=>e.message).join('\n'));return d.toJS();};
const expr=s=>'$'+'{{ '+s+' }}';
test('v1 Node.js declares exactly the typed contract and defaults',()=>{
  const c=JSON.parse(fs.readFileSync(path.join(root,'contracts/v1.json'),'utf8')),spec=c.workflows['v1-node-ci.yml'],w=load('.github/workflows/v1-node-ci.yml');
  const defs=Object.assign({},...spec.sets.map(s=>c.inputSets[s]),spec.inputs),actual=w.on.workflow_call.inputs;
  assert.deepEqual(Object.keys(actual).sort(),Object.keys(defs).sort());
  for(const [k,v] of Object.entries(defs)){assert.equal(actual[k].type,v.type,k);assert.equal(actual[k].required,v.required,k);if(Object.hasOwn(v,'default'))assert.equal(actual[k].default,v.default,k);}
  assert.deepEqual(Object.keys(w.on),['workflow_call']);assert.deepEqual(w.permissions,{contents:'read'});
  assert.deepEqual(Object.keys(w.on.workflow_call.outputs),spec.outputs);assert.ok(!w.on.workflow_call.secrets);
  for(const [k,v] of Object.entries({line_threshold:80,branch_threshold:80,node_version:'22',install_mode:'none',test_profile:'node-test',coverage_required:false,allow_live_smoke:false,allow_release_runners:false}))assert.equal(actual[k].default,v);
});
test('Node composes existing shared planner, checkout, artifact and gate',()=>{
  const w=load('.github/workflows/v1-node-ci.yml'),q=w.jobs.quality;
  assert.match(w.jobs.plan.uses,/v1-ci-plan\.yml@[a-f0-9]{40}$/);
  assert.equal(w.jobs.plan.with.os_matrix,'both');
  assert.deepEqual(q.needs,['config','plan']);
  assert.equal(q.if,expr('needs.plan.outputs.source_commit == inputs.source_commit'));
  assert.equal(q['runs-on'],expr('matrix.runner'));
  assert.equal(q.steps[0].with.source_object,expr('needs.plan.outputs.source_object'));
  assert.equal(q.steps[0].with.operation,'checkout');
  const n=q.steps.find(s=>s.id==='node');
  assert.equal(n.with.runner_environment,expr('runner.environment'));
  assert.equal(n.with.runner_name,expr('runner.name'));
  assert.equal(n.with.trusted_runner,expr('needs.plan.outputs.trusted_runner'));
  assert.equal(n.with.tag_candidate,expr('needs.plan.outputs.tag_candidate'));
  assert.match(n.uses,/node-quality@[a-f0-9]{40}$/);
  assert.equal(n.uses,w.jobs.config.steps.find(s=>s.with?.operation==='validate').uses);
  assert.equal(n.uses,w.jobs.report.steps.find(s=>s.id==='aggregate').uses);
  assert.match(w.jobs.gate.uses,/v1-quality-gate\.yml@[a-f0-9]{40}$/);
  assert.deepEqual(w.jobs.gate.needs,JSON.parse(w.jobs.gate.with.required_stages));
  assert.equal(w.jobs.gate.with.stage_results,expr('toJSON(needs)'));
});
test('Node validation is manual only and exercises hosted profiles without live smoke',()=>{
  const w=load('.github/workflows/validate-v1-node.yml');
  assert.deepEqual(Object.keys(w.on),['workflow_dispatch']);
  assert.deepEqual(w.jobs['provider-tests'].strategy.matrix.os,['ubuntu-latest','windows-latest']);
  for(const i of [w.jobs.integration,w.jobs['npm-integration']]){
    assert.equal(i.uses,'./.github/workflows/v1-node-ci.yml');
    assert.equal(i.with.linux_runner,'["ubuntu-latest"]');
    assert.equal(i.with.windows_runner,'["windows-latest"]');
    assert.equal(i.with.allow_release_runners,false);
    assert.equal(i.with.allow_live_smoke,false);
    assert.equal(i.with.coverage_required,true);
  }
  assert.equal(w.jobs.integration.with.test_profile,'node-test');
  assert.equal(w.jobs['npm-integration'].with.test_profile,'npm-test');
  assert.equal(w.jobs['npm-integration'].with.install_mode,'npm-ci');
});
