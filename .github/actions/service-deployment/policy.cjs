'use strict';
const {assert,runner,gate,sha,integer}=require('../ci-infrastructure/policy.cjs');
const {version,relative}=require('../release-platform/identity.cjs');
function list(value,allowed,label){
  const v=JSON.parse(value);
  assert(Array.isArray(v)&&v.length>0&&v.every(x=>allowed.includes(x))&&new Set(v).size===v.length,'Invalid '+label);
  return v;
}
function flag(v){assert(v==='true'||v==='false','Invalid authorization switch');return v==='true';}
function config(o){
  assert(flag(o.allow_deployment),'Deployment must be explicitly enabled');
  gate(['quality'],{quality:o.quality_result});
  sha(o.source_commit);version(o.release_version,o.version_policy);
  assert(o.release_tag==='v'+o.release_version,'Tag/version mismatch');
  assert(/^[1-9]\d{0,15}$/.test(o.quality_artifact_id)&&Number.isSafeInteger(Number(o.quality_artifact_id)),'Invalid quality artifact ID');
  const targets=list(o.targets,['linux','windows'],'deployment targets');
  const stages=list(o.quality_stages,['linux','windows','windows-smoke'],'required quality stages');
  assert(targets.every(t=>stages.includes(t)),'Quality must cover every target OS');
  assert(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(o.artifact_prefix),'Invalid report artifact prefix');
  assert(/^(?:2[2-9]|[3-9]\d)(?:\.(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*))?)?$/.test(o.node_version),'Node 22+ required');
  assert(/^\d+$/.test(o.timeout_minutes)&&/^\d+$/.test(o.hook_timeout_seconds)&&/^\d+$/.test(o.retention_days),'Invalid numeric configuration');
  const timeout=integer(Number(o.timeout_minutes),5,60,'job timeout');
  const hookTimeout=integer(Number(o.hook_timeout_seconds),10,900,'hook timeout');
  assert(3*hookTimeout+90<timeout*60,'Reserve time for health, rollback and diagnostics');
  integer(Number(o.retention_days),0,90,'retention');
  const mode=o.transaction_mode;
  assert(['integrated','managed'].includes(mode),'Invalid transaction mode');
  assert(mode==='managed'?Boolean(o.health_script&&o.rollback_script):!o.health_script&&!o.rollback_script,'Managed mode requires both health and rollback hooks; integrated mode owns them internally');
  for(const s of [o.deploy_script,o.health_script,o.rollback_script].filter(Boolean)){
    relative(s);assert(/\.(?:mjs|cjs|js|ps1|py)$/i.test(s),'Unsupported reviewed hook type');
  }
  assert(o.deploy_script&&new Set([o.deploy_script,o.health_script,o.rollback_script].filter(Boolean)).size===(mode==='managed'?3:1),'Distinct deployment hooks required');
  const appConfig=JSON.parse(o.deployment_config);
  assert(appConfig&&typeof appConfig==='object'&&!Array.isArray(appConfig)&&Object.keys(appConfig).length<=32&&Object.entries(appConfig).every(([k,v])=>/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(k)&&typeof v==='string'&&v.length<=1024&&!/[\r\n\0]/.test(v)),'Invalid application configuration');
  assert(o.deployment_config.length<=8192,'Application configuration too large');
  return {targets,stages,timeout,hookTimeout,mode,appConfig};
}
function authorize(identity,verified,o){
  assert(identity.kind==='tag'&&identity.eventName==='push'&&identity.ref==='refs/tags/'+o.release_tag,'Deployment requires a verified new tag push, not a branch or manual dispatch');
  assert(verified.kind==='tag'&&verified.eligible&&verified.commit===o.source_commit&&verified.version===o.release_version&&verified.tag===o.release_tag,'Deployment release identity mismatch');
  sha(verified.object);
  return verified;
}
function targetMatrix(o,targets){
  return {include:targets.map(target=>{
    // No production fallback: this must be an explicitly configured persistent runner.
    const raw=o[target+'_runner']||o[target+'_runner_default'];
    assert(raw,'Missing explicit '+target+' deployment runner configuration');
    const selected=runner(raw,target);
    assert(typeof selected!=='string'&&(Array.isArray(selected)||selected&&typeof selected==='object'),'Deployment requires a persistent runner label/group, not a hosted fallback');
    return {target,runner:selected};
  })};
}
function actualTarget(target,environment,os){
  assert(['linux','windows'].includes(target)&&environment==='self-hosted'&&os===(target==='linux'?'Linux':'Windows'),'Deployment must run on the authorized actual self-hosted target OS');
}
function sameSource(expected,fresh){
  assert(fresh.commit===expected.commit&&fresh.object===expected.object&&fresh.tag===expected.tag,'Tag moved after hosted preflight');
}
module.exports={list,config,authorize,targetMatrix,actualTarget,sameSource};
