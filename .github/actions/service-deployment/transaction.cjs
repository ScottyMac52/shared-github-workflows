'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {assert}=require('../ci-infrastructure/policy.cjs');
const {safe,childEnv}=require('../release-platform/identity.cjs');
const {json}=require('./evidence.cjs');
const outcomes=['applied','already-current','deferred','healthy','rolled-back','rollback-failed','failed','restored','unchanged'];
const healths=['passed','failed','unknown','pending'];
const rollbacks=['not-needed','restored','unchanged','failed','unknown'];
const rollbackHealths=['passed','failed','unknown','not-needed'];
function receipt(file,id,target,operation){
  const r=json(file,65536);
  assert(r.schema===1&&r.target===target&&r.operation===operation&&r.version===id.version&&r.commit===id.commit&&r.tag===id.tag,'Hook receipt identity mismatch');
  assert(outcomes.includes(r.outcome)&&healths.includes(r.health)&&rollbacks.includes(r.rollback)&&rollbackHealths.includes(r.rollbackHealth),'Invalid hook receipt state');
  return {outcome:r.outcome,health:r.health,rollback:r.rollback,rollbackHealth:r.rollbackHealth};
}
function findProgram(name){
  for(const item of (process.env.PATH||process.env.Path||'').split(path.delimiter)){
    if(!item||!path.isAbsolute(item))continue;
    const candidate=path.join(item,process.platform==='win32'?name+'.exe':name);
    if(fs.existsSync(candidate)&&fs.statSync(candidate).isFile())return fs.realpathSync(candidate);
  }
  throw Error('Required runner runtime unavailable: '+name);
}
function nodeRuntime(wanted){
  const node=findProgram('node');
  const r=spawnSync(node,['--version'],{env:childEnv(),encoding:'utf8',timeout:10000,windowsHide:true});
  const actual=r.stdout?.trim();
  assert(!r.error&&r.status===0&&/^v\d+\.\d+\.\d+$/.test(actual),'Cannot verify Node runtime');
  const expected=wanted.split('.').map(Number),v=actual.slice(1).split('.').map(Number);
  assert(v[0]>=22&&expected.every((n,i)=>v[i]===n),'Selected Node runtime version mismatch');
  return node;
}
function makeInvoker({root,temp,id,target,o,hookTimeout,node}){
  const files={deploy:o.deploy_script,health:o.health_script,rollback:o.rollback_script};
  const resolved=Object.fromEntries(Object.entries(files).filter(([,v])=>v).map(([k,v])=>[k,safe(root,v)]));
  // Resolve all requested hook paths and runtimes before any deployment mutation.
  const commands={};
  for(const [phase,file] of Object.entries(resolved)){
    const ext=path.extname(file).toLowerCase();
    if(['.mjs','.cjs','.js'].includes(ext))commands[phase]=[node,file];
    else if(ext==='.ps1')commands[phase]=[findProgram('pwsh'),'-NoLogo','-NoProfile','-NonInteractive','-File',file];
    else if(ext==='.py')commands[phase]=[findProgram(process.platform==='win32'?'python':'python3'),'-I',file];
    else throw Error('Unsupported deployment hook');
  }
  return function invoke(operation){
    const command=commands[operation];assert(command,'Unconfigured hook');
    const file=path.join(temp,operation+'-receipt.json');
    assert(!fs.existsSync(file),'Stale hook receipt');
    const env=childEnv({
      RELEASE_VERSION:id.version,RELEASE_TAG:id.tag,RELEASE_COMMIT:id.commit,RELEASE_OBJECT:id.object,
      CI_SOURCE_COMMIT:id.commit,CI_WORKSPACE:root,DEPLOY_TARGET:target,DEPLOY_OPERATION:operation,
      DEPLOY_RESULT_PATH:file,DEPLOY_STATE_PATH:path.join(temp,'prior-state.json'),CI_DEPLOY_CONFIG:o.deployment_config,
      DEPLOY_RUN_ID:process.env.GITHUB_RUN_ID||'',DEPLOY_RUN_ATTEMPT:process.env.GITHUB_RUN_ATTEMPT||'',
      ...(process.env.ProgramData?{ProgramData:process.env.ProgramData}:{}),
      ...(process.env.PROGRAMDATA?{PROGRAMDATA:process.env.PROGRAMDATA}:{})
    });
    console.log('Executing reviewed '+operation+' hook');
    const r=spawnSync(command[0],command.slice(1),{cwd:root,env,stdio:'inherit',timeout:hookTimeout*1000,windowsHide:true,shell:false});
    let result=null;
    try{result=receipt(file,id,target,operation);}catch{}
    return {ok:!r.error&&r.status===0,receipt:result,reason:r.error?.code==='ETIMEDOUT'?'hook-timeout':r.error?'hook-start-failed':r.status!==0?'hook-failed':result?'ok':'missing-or-invalid-receipt'};
  };
}
function call(invoke,phase){
  try{return invoke(phase);}catch{return {ok:false,receipt:null,reason:'hook-exception'};}
}
function status(passed,outcome,health,rollback,rollbackHealth,reason,phases){
  return {passed,outcome,health,rollback,rollbackHealth,reason,phases};
}
function phaseResult(r){return {exitSuccess:r.ok,receipt:r.receipt,reason:r.reason};}
function transaction(mode,invoke){
  const phases={},run=phase=>{const r=call(invoke,phase);phases[phase]=phaseResult(r);return r;};
  const deploy=run('deploy'),d=deploy.receipt;
  const accepted=deploy.ok&&d&&['applied','already-current'].includes(d.outcome)&&d.rollback==='not-needed'&&d.rollbackHealth==='not-needed';
  if(mode==='integrated'){
    if(accepted&&d.health==='passed')return status(true,d.outcome==='applied'?'deployed':'already-current','passed','not-needed','not-needed','ok',phases);
    if(d?.outcome==='deferred'&&d.rollback==='not-needed')return status(false,'deferred','unknown','not-needed','not-needed','stale-or-deferred-release',phases);
    if(d?.outcome==='rolled-back'&&['restored','unchanged'].includes(d.rollback)&&d.rollbackHealth==='passed')
      return status(false,'rolled-back','failed',d.rollback,'passed','deployment-not-healthy',phases);
    return status(false,d?.outcome==='rollback-failed'?'rollback-failed':'failed','unknown',d?.rollback==='failed'?'failed':'unknown',d?.rollbackHealth==='failed'?'failed':'unknown',deploy.reason,phases);
  }
  assert(mode==='managed','Unknown transaction mode');
  if(d?.outcome==='deferred'&&d.rollback==='not-needed')return status(false,'deferred','unknown','not-needed','not-needed','stale-or-deferred-release',phases);
  if(accepted){
    const h=run('health');
    if(h.ok&&h.receipt?.outcome==='healthy'&&h.receipt.health==='passed'&&h.receipt.rollback==='not-needed'&&h.receipt.rollbackHealth==='not-needed')
      return status(true,d.outcome==='applied'?'deployed':'already-current','passed','not-needed','not-needed','ok',phases);
  }
  // Always attempt managed rollback after a failed/uncertain deploy or health hook.
  // The repo-owned rollback consumes the original snapshot and must verify the prior state.
  const r=run('rollback');
  if(r.ok&&r.receipt&&['restored','unchanged'].includes(r.receipt.outcome)&&r.receipt.rollback===r.receipt.outcome&&r.receipt.rollbackHealth==='passed')
    return status(false,'rolled-back','failed',r.receipt.rollback,'passed','deployment-not-healthy',phases);
  return status(false,'rollback-failed','failed','failed','unknown','rollback-unconfirmed',phases);
}
module.exports={receipt,findProgram,nodeRuntime,makeInvoker,transaction,status};
