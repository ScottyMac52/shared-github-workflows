'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const {config,authorize,targetMatrix,actualTarget,sameSource}=require(root+'/.github/actions/service-deployment/policy.cjs');
const {qualityProof,reportTarget,aggregate}=require(root+'/.github/actions/service-deployment/evidence.cjs');
const {artifact,verifyArtifact}=require(root+'/.github/actions/ci-infrastructure/artifacts.cjs');
const {transaction,makeInvoker}=require(root+'/.github/actions/service-deployment/transaction.cjs');
const id={commit:'a'.repeat(40),object:'b'.repeat(40),version:'2.0.0',tag:'v2.0.0',kind:'tag',eligible:true};
const o={allow_deployment:'true',quality_result:'success',quality_artifact_id:'42',source_commit:id.commit,release_version:id.version,release_tag:id.tag,version_policy:'numeric-3',targets:'["linux","windows"]',quality_stages:'["linux","windows"]',artifact_prefix:'service-deploy',node_version:'22',timeout_minutes:'20',hook_timeout_seconds:'180',retention_days:'0',transaction_mode:'integrated',deploy_script:'integrated.mjs',health_script:'',rollback_script:'',deployment_config:'{}',linux_runner:'["self-hosted","Linux","X64"]',windows_runner:'{"group":"deploy-vms","labels":["Windows","X64"]}',linux_runner_default:'',windows_runner_default:''};
const event={kind:'tag',eventName:'push',ref:'refs/tags/'+id.tag};
const prior={version:'1.0.0',commit:'c'.repeat(40)};
function temp(t,prefix='deploy-unit-'){const d=fs.mkdtempSync(path.join(os.tmpdir(),prefix));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;}
test('requires explicit deploy authorization, successful quality, exact tag and complete stages',()=>{
  assert.deepEqual(config(o).targets,['linux','windows']);
  for(const changes of [{allow_deployment:'false'},{quality_result:'failure'},{quality_result:'skipped'},{quality_result:'cancelled'},{quality_artifact_id:'1,2'},{release_tag:'v1.0.0'},{targets:'["linux","linux"]'},{quality_stages:'["linux"]'},{deploy_script:'../x'},{transaction_mode:'managed'},{timeout_minutes:'5',hook_timeout_seconds:'180'}])
    assert.throws(()=>config({...o,...changes}));
  assert.equal(authorize(event,id,o),id);
  for(const i of [{kind:'pr',eventName:'pull_request',ref:'refs/pull/1/merge'},{kind:'branch',eventName:'push',ref:'refs/heads/main'},{kind:'tag',eventName:'workflow_dispatch',ref:event.ref}])assert.throws(()=>authorize(i,id,o));
  assert.throws(()=>authorize(event,{...id,kind:'manifest'},o));
  assert.throws(()=>authorize(event,{...id,commit:'c'.repeat(40)},o));
  assert.throws(()=>sameSource(id,{...id,object:'d'.repeat(40)}),/Tag moved/);
});
test('explicit target groups and labels; never hosted fallback or wrong actual OS',()=>{
  const m=targetMatrix(o,['linux','windows']);assert.deepEqual(m.include[0].runner,['self-hosted','Linux','X64']);assert.equal(m.include[1].runner.group,'deploy-vms');
  for(const runner of ['','["ubuntu-latest"]','["self-hosted","Windows"]','["Linux"]'])assert.throws(()=>targetMatrix({...o,linux_runner:runner},['linux']));
  assert.throws(()=>actualTarget('linux','github-hosted','Linux'));assert.throws(()=>actualTarget('windows','self-hosted','Linux'));actualTarget('windows','self-hosted','Windows');
});
function quality(t,stages=['linux','windows'],failed=''){
  const base=temp(t),dir=path.join(base,'quality');fs.mkdirSync(dir);
  const rows=[];
  for(const stage of stages){
    const name='node-ci-'+stage+'-42-1',child=path.join(dir,name),report=path.join(child,'report');fs.mkdirSync(report,{recursive:true});
    const passed=stage!==failed;
    fs.writeFileSync(path.join(report,'quality.json'),JSON.stringify({stage,passed,errors:passed?[]:['failure']}));
    fs.writeFileSync(path.join(report,'index.html'),'fixture');
    artifact({root:dir,relative:name,name:'quality',runId:'42',attempt:'1',retention:1,commit:id.commit});
    rows.push({stage,report:name+'/report/index.html',passed});
  }
  fs.writeFileSync(path.join(dir,'aggregate.json'),JSON.stringify({stages:rows,errors:failed?['failure']:[]}));
  artifact({root:base,relative:'quality',name:'combined',runId:'42',attempt:'1',retention:1,commit:id.commit});
  return dir;
}
test('full quality proof verifies nested inventories, source and prior same-run attempt',t=>{
  const dir=quality(t);
  assert.deepEqual(qualityProof(dir,id.commit,'42','2',['linux','windows']).stages,['linux','windows']);
  assert.throws(()=>qualityProof(dir,id.commit,'43','2',['linux','windows']),/provenance/);
  assert.throws(()=>qualityProof(dir,id.commit,'42','1',['linux','windows','windows-smoke']),/Incomplete/);
  fs.appendFileSync(path.join(dir,'node-ci-linux-42-1','report','quality.json'),'tamper');
  assert.throws(()=>qualityProof(dir,id.commit,'42','1',['linux','windows']),/digest/);
});
test('missing, failed or duplicate stage cannot prove quality',t=>{
  assert.throws(()=>qualityProof(quality(t,['linux']),id.commit,'42','1',['linux','windows']),/Incomplete/);
  assert.throws(()=>qualityProof(quality(t,['linux','windows'],'windows'),id.commit,'42','1',['linux','windows']),/failures/);
});
function fixture(t,mode,scenario,active=prior){
  const d=temp(t,'deploy-fixture-');fs.cpSync(path.join(root,'tests/deploy-fixture'),d,{recursive:true});
  fs.writeFileSync(path.join(d,'mock-pointer.json'),JSON.stringify(active));
  const state=temp(t,'deploy-state-');
  const opts={...o,transaction_mode:mode,deploy_script:mode==='integrated'?'integrated.mjs':'deploy.mjs',health_script:mode==='managed'?'health.mjs':'',rollback_script:mode==='managed'?'rollback.mjs':'',deployment_config:JSON.stringify({scenario})};
  const cfg=config(opts),target=process.platform==='win32'?'windows':'linux';
  const invoke=makeInvoker({root:d,temp:state,id,target,o:opts,hookTimeout:cfg.hookTimeout,node:process.execPath});
  return {result:transaction(mode,invoke),read:()=>JSON.parse(fs.readFileSync(path.join(d,'mock-pointer.json'),'utf8'))};
}
test('hosted fixture exercises real subprocess transaction and exact released version',t=>{
  for(const mode of ['integrated','managed']){
    const {result,read}=fixture(t,mode,'success');
    assert.equal(result.passed,true);assert.equal(result.health,'passed');assert.deepEqual(read(),{version:id.version,commit:id.commit});
    const repeat=fixture(t,mode,'success',{version:id.version,commit:id.commit});assert.equal(repeat.result.outcome,'already-current');
  }
});
test('failed health and deploy restore original mock pointer; rollback failure remains failure',t=>{
  for(const mode of ['integrated','managed']){
    const {result,read}=fixture(t,mode,'unhealthy');
    assert.equal(result.passed,false);assert.equal(result.outcome,'rolled-back');assert.equal(result.rollbackHealth,'passed');assert.deepEqual(read(),prior);
    const broken=fixture(t,mode,'rollback-failure');assert.equal(broken.result.passed,false);assert.equal(broken.result.outcome,'rollback-failed');
  }
  const failed=fixture(t,'managed','deploy-failure');assert.equal(failed.result.outcome,'rolled-back');assert.deepEqual(failed.read(),prior);
});
test('deferred releases and same-version different-commit never change active pointer',t=>{
  for(const active of [{version:'3.0.0',commit:'d'.repeat(40)},{version:id.version,commit:'d'.repeat(40)}]){
    const x=fixture(t,'managed','success',active);assert.equal(x.result.outcome,'deferred');assert.equal(x.result.passed,false);assert.deepEqual(x.read(),active);
  }
});
test('uncertain deployment, timeout or missing receipts fail and attempt managed rollback',()=>{
  const calls=[];
  const r=transaction('managed',phase=>{calls.push(phase);return {ok:false,receipt:null,reason:'hook-timeout'};});
  assert.deepEqual(calls,['deploy','rollback']);assert.equal(r.outcome,'rollback-failed');
  assert.equal(transaction('integrated',()=>({ok:true,receipt:null,reason:'missing-or-invalid-receipt'})).passed,false);
});
test('target aggregate preserves failures and missing target reports',t=>{
  const base=temp(t),download=path.join(base,'downloads'),dir=path.join(base,'aggregate');fs.mkdirSync(download);fs.mkdirSync(dir);
  const env={run:process.env.GITHUB_RUN_ID,attempt:process.env.GITHUB_RUN_ATTEMPT,summary:process.env.GITHUB_STEP_SUMMARY};
  process.env.GITHUB_RUN_ID='42';process.env.GITHUB_RUN_ATTEMPT='1';delete process.env.GITHUB_STEP_SUMMARY;
  t.after(()=>{for(const [key,value] of [['GITHUB_RUN_ID',env.run],['GITHUB_RUN_ATTEMPT',env.attempt],['GITHUB_STEP_SUMMARY',env.summary]]){if(value===undefined)delete process.env[key];else process.env[key]=value;}});
  const name='service-deploy-target-linux-42-1',child=path.join(download,name);fs.mkdirSync(child);
  reportTarget(child,id,'linux','42','1',o.quality_artifact_id,'fixture-linux',{passed:true,outcome:'deployed',health:'passed',rollback:'not-needed',rollbackHealth:'not-needed'});
  artifact({root:download,relative:name,name:'test',runId:'42',attempt:'1',retention:1,commit:id.commit});
  assert.equal(aggregate(dir,download,id,['linux','windows'],o),false);
  const report=JSON.parse(fs.readFileSync(path.join(dir,'aggregate.json')));
  assert.equal(report.targets[0].passed,true);assert.equal(report.targets[1].outcome,'missing-or-invalid');
});
