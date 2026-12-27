'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const YAML=require('yaml');
const root=path.resolve(__dirname,'../..');
const load=p=>{const d=YAML.parseDocument(fs.readFileSync(path.join(root,p),'utf8'),{version:'1.2',uniqueKeys:true});assert.equal(d.errors.length,0,d.errors.map(e=>e.message).join('\n'));return d.toJS();};
const contract=JSON.parse(fs.readFileSync(path.join(root,'contracts/v1.json'),'utf8'));
const spec=contract.workflows['v1-dotnet-ci.yml'];
const expr=s=>'$'+'{{ '+s+' }}';
test('Phase 1B public workflow exactly implements proposed typed inputs and output',()=>{
  const w=load('.github/workflows/v1-dotnet-ci.yml'),call=w.on.workflow_call;
  const declared=Object.assign({},...spec.sets.map(s=>contract.inputSets[s]),spec.inputs);
  assert.deepEqual(Object.keys(call.inputs).sort(),Object.keys(declared).sort());
  for(const [name,p] of Object.entries(declared)){
    assert.equal(call.inputs[name].type,p.type,name);
    assert.equal(call.inputs[name].required,p.required,name);
    if(Object.hasOwn(p,'default'))assert.equal(call.inputs[name].default,p.default,name);
  }
  assert.deepEqual(Object.keys(call.outputs),spec.outputs);
  assert.deepEqual(Object.keys(w.on),['workflow_call']);
  assert.deepEqual(w.permissions,{contents:'read'});
  assert.equal(call.inputs.line_threshold.default,80);
  assert.equal(call.inputs.branch_threshold.default,80);
  assert.equal(call.inputs.crap_ceiling.default,50);
});
test('Phase 1B composes hosted planning, matrix source proof, diagnostic upload and required gate',()=>{
  const w=load('.github/workflows/v1-dotnet-ci.yml'),j=w.jobs,q=j.quality;
  assert.match(j.plan.uses,/\/v1-ci-plan\.yml@[a-f0-9]{40}$/);
  assert.equal(j.config['runs-on'],'ubuntu-latest');
  assert.deepEqual(q.needs,['config','plan']);
  assert.equal(q.if,expr('needs.plan.outputs.source_commit == inputs.source_commit'));
  assert.equal(q.strategy['fail-fast'],false);
  assert.equal(q['runs-on'],expr('matrix.runner'));
  assert.equal(q.steps[0].with.source_object,expr('needs.plan.outputs.source_object'));
  assert.equal(q.steps[0].with.source_commit,expr('needs.plan.outputs.source_commit'));
  assert.equal(q.steps[0].with.operation,'checkout');
  const u=q.steps.find(s=>s.name?.includes('Upload stage diagnostics'));
  assert.match(u.uses,/\/upload-ci-artifact@[a-f0-9]{40}$/);
  assert.ok(u.if.includes('always()'));
  assert.equal(j.report['runs-on'],'ubuntu-latest');
  assert.equal(j.gate.if,expr('always()'));
  assert.match(j.gate.uses,/\/v1-quality-gate\.yml@[a-f0-9]{40}$/);
  assert.deepEqual(j.gate.needs,JSON.parse(j.gate.with.required_stages));
  assert.equal(j.gate.with.stage_results,expr('toJSON(needs)'));
  for(const id of ['config','quality','report']) {
    const s=j[id].steps.find(s=>s.uses?.includes('/dotnet-quality@'));
    assert.match(s.uses,/@[a-f0-9]{40}$/);
    assert.equal(s.uses,j.config.steps[1].uses);
  }
  assert.ok(!q['continue-on-error']);
  assert.ok(!w.on.workflow_call.secrets);
});
test('Legacy Linux coverage artifact is opt-in and exported alongside the immutable gate evidence',()=>{
  const w=load('.github/workflows/v1-dotnet-ci.yml'),j=w.jobs;
  assert.equal(w.on.workflow_call.inputs.publish_legacy_coverage_artifact.default,false);
  const guard=j.config.steps.find(s=>s.name==='Reject incompatible legacy coverage export');
  assert.equal(guard.if,expr("inputs.publish_legacy_coverage_artifact && (!inputs.linux_tests || !inputs.coverage_required || inputs.coverage_os == 'windows')"));
  assert.match(guard.run,/exit 1/);
  const alias=j.quality.steps.find(s=>s.name==='Upload legacy Linux coverage artifact');
  assert.equal(alias.if,expr("always() && !cancelled() && inputs.publish_legacy_coverage_artifact && matrix.stage == 'linux' && steps.dotnet.outputs.diagnostics_dir != ''"));
  assert.match(alias.uses,/^actions\/upload-artifact@[a-f0-9]{40}$/);
  assert.equal(alias.with.name,'coverage');
  assert.equal(alias.with.path.trim(),['*.opencover.xml','*.cobertura.xml','*.trx'].map(extension=>expr('steps.dotnet.outputs.diagnostics_dir')+'/raw/**/'+extension).join('\n'));
  assert.equal(alias.with['if-no-files-found'],'error');
  assert.equal(alias.with.overwrite,false);
  assert.ok(j.quality.steps.some(s=>s.name==='Upload stage diagnostics'));
  assert.deepEqual(j.gate.needs,['config','plan','quality','report']);
});
test('Manual validation is hosted only and does not create a release or auto-trigger',()=>{
  const w=load('.github/workflows/validate-v1-dotnet.yml');
  assert.deepEqual(Object.keys(w.on),['workflow_dispatch']);
  assert.deepEqual(w.jobs['provider-tests'].strategy.matrix.os,['ubuntu-latest','windows-latest']);
  const i=w.jobs.integration;
  assert.equal(i.uses,'./.github/workflows/v1-dotnet-ci.yml');
  assert.equal(i.with.linux_runner,'["ubuntu-latest"]');
  assert.equal(i.with.windows_runner,'["windows-latest"]');
  assert.equal(i.with.allow_release_runners,false);
  assert.equal(i.with.coverage_os,'both');
  assert.equal(i.with.publish_legacy_coverage_artifact,true);
  const alias=w.jobs['verify-legacy-coverage'];
  assert.equal(alias.needs,'integration');
  assert.equal(alias['runs-on'],'ubuntu-latest');
  assert.equal(alias.steps[0].with.name,'coverage');
  assert.deepEqual(w.permissions,{contents:'read'});
});
