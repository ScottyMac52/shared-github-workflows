'use strict';
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const YAML=require('yaml');
const root=path.resolve(__dirname,'../..');
const load=p=>{const d=YAML.parseDocument(fs.readFileSync(path.join(root,p),'utf8'),{version:'1.2',uniqueKeys:true});assert.equal(d.errors.length,0,d.errors.map(e=>e.message).join('\n'));return d.toJS();};
const pin=/^ScottyMac52\/shared-github-workflows\/\.github\/actions\/ci-infrastructure@[a-f0-9]{40}$/;
test('Phase 1A entrypoints only accept explicit reusable calls and least privilege',()=>{
  const p=load('.github/workflows/v1-ci-plan.yml'),g=load('.github/workflows/v1-quality-gate.yml');
  assert.deepEqual(Object.keys(p.on),['workflow_call']);assert.deepEqual(Object.keys(g.on),['workflow_call']);
  assert.deepEqual(p.permissions,{contents:'read'});assert.deepEqual(g.permissions,{});
  assert.equal(p.jobs.plan['runs-on'],'${{ fromJSON(inputs.planning_runner) }}');assert.equal(g.jobs.gate['runs-on'],'${{ fromJSON(inputs.control_runner) }}');
  assert.match(p.jobs.plan.steps[0].uses,pin);assert.equal(g.jobs.gate.steps[0].uses,p.jobs.plan.steps[0].uses);
  assert.equal(p.on.workflow_call.inputs.allow_release_runners.default,false);
  for(const v of ['source_commit','source_object','matrix','required_stages','timeout_minutes','retention_days','concurrency','cancel_in_progress'])assert.ok(p.on.workflow_call.outputs[v]);
});
test('Artifact wrapper pins immutable upload and shares provider implementation',()=>{
  const p=load('.github/workflows/v1-ci-plan.yml'),a=load('.github/actions/upload-ci-artifact/action.yml');
  assert.equal(a.runs.using,'composite');assert.equal(a.runs.steps[0].uses,p.jobs.plan.steps[0].uses);
  assert.match(a.runs.steps[1].uses,/^actions\/upload-artifact@[a-f0-9]{40}$/);
  assert.equal(a.runs.steps[1].with.overwrite,false);assert.equal(a.runs.steps[1].with['if-no-files-found'],'error');
  assert.ok(a.outputs.artifact_id);assert.ok(a.outputs.artifact_digest);
});
test('Example matrix fails closed, rechecks exact object and uses direct needs gate',()=>{
  const f=load('tests/infrastructure/fixtures/adapter-plan.yml');
  const q=f.jobs.quality,g=f.jobs.gate;
  assert.equal(q.needs,'plan');assert.equal(q.strategy['fail-fast'],false);
  assert.equal(q.steps[0].with.source_commit,'${{ needs.plan.outputs.source_commit }}');
  assert.equal(q.steps[0].with.source_object,'${{ needs.plan.outputs.source_object }}');
  assert.deepEqual(g.needs,['plan','quality']);
  assert.equal(g.with.stage_results,'${{ toJSON(needs) }}');
  assert.deepEqual(JSON.parse(g.with.required_stages),['plan','quality']);
  assert.ok(!q['continue-on-error']);
});
