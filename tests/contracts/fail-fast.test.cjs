'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),YAML=require('yaml');
const root=path.resolve(__dirname,'../..');
const load=n=>{const d=YAML.parseDocument(fs.readFileSync(path.join(root,'.github/workflows',n),'utf8'),{version:'1.2',uniqueKeys:true});assert.equal(d.errors.length,0);return d.toJS();};
const expr=s=>'$'+'{{ '+s+' }}';
test('all build adapters fail fast, skip normal aggregation after failure and retain failing job diagnostics',()=>{
  for(const stack of ['dotnet','python','node']){
    const jobs=load('v1-'+stack+'-ci.yml').jobs;
    assert.equal(jobs.plan.with.planning_runner,expr('inputs.planning_runner'));
    assert.equal(jobs.plan.needs,undefined);assert.equal(jobs.config.needs,'plan');
    assert.deepEqual(jobs.quality.needs,['config','plan']);
    assert.equal(jobs.quality.strategy['fail-fast'],true);
    assert.equal(jobs.report.if,expr("!cancelled() && needs.config.result == 'success' && needs.plan.result == 'success' && needs.quality.result == 'success' && needs.plan.outputs.source_commit == inputs.source_commit"));
    assert.ok(jobs.quality.steps.some(s=>s.if?.includes('always() && !cancelled()')&&s.uses?.includes('/upload-ci-artifact@')));
    assert.equal(jobs.gate.if,expr('always() && !cancelled()'));
    assert.deepEqual(jobs.gate.needs,['config','plan','quality','report']);
  }
});
test('deployment transaction matrix is not cancelled mid-operation',()=>{
  const jobs=load('v1-deploy-service.yml').jobs;
  assert.equal(jobs.deploy.strategy['fail-fast'],false);
  assert.deepEqual(jobs.deploy.needs,['preflight']);
});

test('Windows .NET PowerShell hooks bootstrap PowerShell before provider execution',()=>{
  const steps=load('v1-dotnet-ci.yml').jobs.quality.steps;
  const bootstrap=steps.findIndex(s=>s.uses?.includes('/setup-windows-powershell@'));
  const execution=steps.findIndex(s=>s.id==='dotnet');
  assert.ok(bootstrap>=0 && bootstrap<execution);
  for(const input of ['validation_script','windows_validation_script','smoke_script']){
    assert.ok(steps[bootstrap].if.includes("endsWith(inputs."+input+", '.ps1')"));
  }
  assert.ok(steps[bootstrap].if.includes("runner.os == 'Windows'"));
});
