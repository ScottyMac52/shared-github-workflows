'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),YAML=require('yaml');
const root=path.resolve(__dirname,'../..');
const load=p=>{const d=YAML.parseDocument(fs.readFileSync(path.join(root,p),'utf8'),{version:'1.2',uniqueKeys:true});assert.equal(d.errors.length,0,d.errors.map(e=>e.message).join('\n'));return d.toJS();};
const e=s=>'$'+'{{ '+s+' }}';
test('service deployment implements typed least-privilege contract and explicit authorization',()=>{
  const c=JSON.parse(fs.readFileSync(path.join(root,'contracts/v1.json'),'utf8')),spec=c.workflows['v1-deploy-service.yml'],w=load('.github/workflows/v1-deploy-service.yml');
  const defs=Object.assign({},...spec.sets.map(s=>c.inputSets[s]),spec.inputs),actual=w.on.workflow_call.inputs;
  assert.deepEqual(Object.keys(actual).sort(),Object.keys(defs).sort());
  for(const [k,v] of Object.entries(defs)){assert.equal(actual[k].type,v.type,k);assert.equal(actual[k].required,v.required,k);if(Object.hasOwn(v,'default'))assert.equal(actual[k].default,v.default,k);}
  assert.deepEqual(Object.keys(w.on),['workflow_call']);assert.deepEqual(w.permissions,{contents:'read'});
  assert.deepEqual(Object.keys(w.on.workflow_call.outputs),spec.outputs);assert.ok(!w.on.workflow_call.secrets);
  assert.equal(actual.allow_deployment.default,false);assert.equal(actual.quality_artifact_id.required,true);
  assert.deepEqual(spec.inputs.quality_artifact_id.from,{stage:'quality',output:'coverage_artifact_id'});
});
test('preflight verifies quality before scheduling exact targets and no cancellation of active deployment',()=>{
  const w=load('.github/workflows/v1-deploy-service.yml'),p=w.jobs.preflight,d=w.jobs.deploy,r=w.jobs.report,g=w.jobs.gate;
  assert.equal(w.concurrency.group,'shared-v1-service-deployment-'+e('github.repository'));assert.equal(w.concurrency['cancel-in-progress'],false);
  assert.equal(p['runs-on'],'ubuntu-latest');
  assert.equal(p.steps[1].with['artifact-ids'],e('inputs.quality_artifact_id'));assert.equal(p.steps[1].with['digest-mismatch'],'error');
  assert.equal(p.steps[2].with.operation,'quality');assert.equal(p.steps[0].with.configuration,e('toJSON(inputs)'));assert.equal(p.steps[2].with.configuration,e('toJSON(inputs)'));assert.deepEqual(d.needs,['preflight']);
  assert.equal(d.strategy['fail-fast'],false);assert.equal(d.strategy.matrix,e('fromJSON(needs.preflight.outputs.matrix)'));assert.equal(d['runs-on'],e('matrix.runner'));
  assert.equal(d.steps[0].with.operation,'target-guard');assert.equal(d.steps[0].with.runner_environment,e('runner.environment'));assert.equal(d.steps[0].with.runner_os,e('runner.os'));
  assert.equal(d.steps[1].with.source_object,e('needs.preflight.outputs.source_object'));assert.equal(d.steps.find(x=>x.id==='transaction').with.source_object,e('needs.preflight.outputs.source_object'));
  assert.equal(r['runs-on'],'ubuntu-latest');assert.deepEqual(r.needs,['preflight','deploy']);assert.deepEqual(g.needs,JSON.parse(g.with.required_stages));assert.equal(g.with.stage_results,e('toJSON(needs)'));
  for(const job of [p,d,r])for(const s of job.steps)if(s.uses)assert.match(s.uses,/@[a-f0-9]{40}$/);
  for(const job of [p,d,r])assert.ok(!job.permissions||job.permissions.contents==='read');
});
test('manual deployment validation only runs disposable fixtures on hosted Windows/Linux',()=>{
  const w=load('.github/workflows/validate-v1-deployment.yml');
  assert.deepEqual(Object.keys(w.on),['workflow_dispatch']);assert.deepEqual(w.permissions,{contents:'read'});
  assert.deepEqual(Object.keys(w.jobs),['provider-tests']);assert.deepEqual(w.jobs['provider-tests'].strategy.matrix.os,['ubuntu-latest','windows-latest']);
  assert.ok(w.jobs['provider-tests'].steps.every(s=>!s.uses?.includes('v1-deploy-service')));
});
