'use strict';
const fs=require('node:fs'),path=require('node:path');
const {assert,sha}=require('../ci-infrastructure/policy.cjs');
const {context,resolve,safe}=require('../release-platform/identity.cjs');
const {config,authorize,targetMatrix,actualTarget,sameSource}=require('./policy.cjs');
const {qualityProof,reportTarget,aggregate}=require('./evidence.cjs');
const {nodeRuntime,makeInvoker,transaction,status}=require('./transaction.cjs');
const env=process.env;
const contract=require('../../../contracts/v1.json'),spec=contract.workflows['v1-deploy-service.yml'];
const definitions=Object.assign({},...spec.sets.map(k=>contract.inputSets[k]),spec.inputs);
const internals=Object.fromEntries(Object.entries(env).filter(([k])=>k.startsWith('INPUT_')).map(([k,v])=>[k.slice(6).toLowerCase(),v]));
let o;
function readOptions(){
  const input=JSON.parse(internals.configuration);
  assert(input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length===Object.keys(definitions).length,'Invalid deploy contract configuration');
  const normalized={};
  for(const [key,def] of Object.entries(definitions)){
    assert(Object.hasOwn(input,key)&&typeof input[key]===def.type,'Invalid typed input: '+key);
    normalized[key]=String(input[key]);
  }
  // Workflow runtime inputs cannot override contract inputs.
  return {...internals,...normalized};
}
function out(k,v){
  const s=typeof v==='string'?v:JSON.stringify(v);assert(!/[\r\n]/.test(s),'Invalid output');fs.appendFileSync(env.GITHUB_OUTPUT,k+'='+s+'\n');
}
function dir(root,prefix,stateKey){
  const p=fs.mkdtempSync(path.join(root,prefix));fs.appendFileSync(env.GITHUB_STATE,stateKey+'='+p+'\n');return p;
}
function hosted(){assert(o.runner_environment==='github-hosted','Deployment preflight and reporting must be hosted');}
function resolved(){
  const opts={...o,allow_manifest_release:'false',allow_release_runners:'false',linux_runner:'',windows_runner:'',windows_runner_default:'',manifest_path:'',version_validation_script:''};
  const {identity}=context(opts);
  assert(identity.kind==='tag'&&identity.eventName==='push','Deployment requires a new trusted version tag push');
  return authorize(identity,resolve(opts,{requireRelease:true}),o);
}
function expected(){
  return {commit:sha(o.source_commit),object:sha(o.source_object),version:o.release_version,tag:o.release_tag};
}
function checkout(){
  const root=path.resolve(o.source_path),workspace=path.resolve(env.GITHUB_WORKSPACE);
  assert(path.dirname(root)===workspace&&/^shared-ci-[A-Za-z0-9]+$/.test(path.basename(root))&&!fs.lstatSync(root).isSymbolicLink(),'Expected provider verified checkout');
  assert(fs.realpathSync(root)===root,'Checkout path mismatch');return root;
}
function main(){
  o=readOptions();
  const cfg=config(o);
  if(o.operation==='plan'){
    hosted();
    const id=resolved(),matrix=targetMatrix(o,cfg.targets);
    out('source_commit',id.commit);out('source_object',id.object);out('matrix',matrix);out('required_targets',cfg.targets);return;
  }
  const id=expected();
  if(o.operation==='quality'){
    hosted();
    const proof=qualityProof(safe(env.GITHUB_WORKSPACE,'deploy-quality','dir'),id.commit,env.GITHUB_RUN_ID,env.GITHUB_RUN_ATTEMPT,cfg.stages);
    console.log('Verified complete quality matrix: '+proof.stages.join(', '));return;
  }
  if(o.operation==='target-guard'){
    assert(cfg.targets.includes(o.target),'Unexpected deployment target');actualTarget(o.target,o.runner_environment,o.runner_os);return;
  }
  if(o.operation==='aggregate'){
    hosted();
    const report=dir(env.GITHUB_WORKSPACE,'shared-deployment-','report_path');
    out('diagnostics_dir',path.basename(report));
    // Missing download directory is intentionally handled as missing per-target evidence.
    const download=path.join(env.GITHUB_WORKSPACE,'deploy-results');
    if(!aggregate(report,download,id,cfg.targets,o))process.exitCode=1;return;
  }
  assert(o.operation==='deploy','Unknown deployment operation');
  assert(cfg.targets.includes(o.target),'Unexpected target');actualTarget(o.target,o.runner_environment,o.runner_os);
  assert(o.runner_name&&o.runner_name.length<=200&&!/[\r\n]/.test(o.runner_name),'Invalid runner identity');
  const report=dir(env.GITHUB_WORKSPACE,'shared-deployment-','report_path');
  out('diagnostics_dir',path.basename(report));
  let result;
  try{
    const root=checkout(),temp=dir(env.RUNNER_TEMP,'shared-deploy-state-','state_path');
    const runtime=nodeRuntime(o.node_version);
    const invoke=makeInvoker({root,temp,id,target:o.target,o,hookTimeout:cfg.hookTimeout,node:runtime});
    // Fresh tag/object and default-branch ancestry verification immediately before any mutation.
    const current=resolved();
    sameSource(id,current);
    result=transaction(cfg.mode,invoke);
  }catch(e){
    console.error('Deployment pre-mutation validation failed: '+String(e.message).replace(/[\r\n]/g,' '));
    result=status(false,'not-started','unknown','not-needed','not-needed','pre-mutation-validation-failed',{});
  }
  reportTarget(report,id,o.target,env.GITHUB_RUN_ID,env.GITHUB_RUN_ATTEMPT,o.quality_artifact_id,o.runner_name,result);
  if(!result.passed)process.exitCode=1;
}
try{main();}catch(e){console.error('Service deployment failed: '+String(e.message).replace(/[\r\n]/g,' '));process.exitCode=1;}
