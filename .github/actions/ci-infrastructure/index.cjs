'use strict';
const fs=require('node:fs'), path=require('node:path');
const {assert,identify,plan,gate,sha,trustedRouting,runner}=require('./policy.cjs');
const {verifySource}=require('./source.cjs');
const {artifact}=require('./artifacts.cjs');
const env=process.env;
const input=name=>env['INPUT_'+name.toUpperCase()]??'';
const bool=name=>{const s=input(name);assert(s==='true'||s==='false','Invalid '+name);return s==='true';};
const num=name=>{const s=input(name);assert(/^\d+$/.test(s),'Invalid '+name);return Number(s);};
function output(key,value){
  const s=typeof value==='string'?value:JSON.stringify(value);
  assert(!/[\r\n]/.test(s),'Invalid output');
  fs.appendFileSync(env.GITHUB_OUTPUT,key+'='+s+'\n');
}
function main(){
  const mode=input('operation');
  if(mode==='report-directory'){
    const dir=fs.mkdtempSync(path.join(env.GITHUB_WORKSPACE,'shared-report-'));
    fs.appendFileSync(env.GITHUB_STATE,'report_path='+dir+'\n');
    output('report_directory',path.basename(dir));return;
  }
  if(mode==='gate'){
    gate(JSON.parse(input('required_stages')),JSON.parse(input('stage_results')));
    output('gate_passed','true');return;
  }
  if(mode==='artifact'){
    const a=artifact({root:env.GITHUB_WORKSPACE,relative:input('artifact_directory'),name:input('artifact_name'),
      runId:env.GITHUB_RUN_ID,attempt:env.GITHUB_RUN_ATTEMPT,retention:num('retention_days'),commit:sha(input('source_commit'))});
    output('artifact_path',a.path);output('artifact_name',a.name);output('retention_days',a.retention);return;
  }
  assert(['plan','checkout'].includes(mode),'Unknown infrastructure operation');
  const server=env.GITHUB_SERVER_URL;
  assert(server==='https://github.com','Unsupported GitHub server');
  const ctx={event:JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH,'utf8')),repository:env.GITHUB_REPOSITORY,
    eventName:env.GITHUB_EVENT_NAME,ref:env.GITHUB_REF,sha:env.GITHUB_SHA,actor:env.GITHUB_ACTOR,actorId:env.GITHUB_ACTOR_ID,triggeringActor:env.GITHUB_TRIGGERING_ACTOR};
  const identity=identify(ctx,input('default_branch'),input('trusted_pr_actors'));
  if(mode==='plan' && env.RUNNER_ENVIRONMENT==='self-hosted'){
    assert(trustedRouting(identity,input('pr_runner_policy'),bool('allow_release_runners')),'Untrusted source cannot plan on persistent runner');
    assert(runner(input('linux_runner')||input('linux_runner_default'),'linux')!=='ubuntu-latest','Self-hosted planning requires configured Linux runner');
  }
  const token=input('token');assert(token,'Read token required');
  const expected=mode==='checkout'?sha(input('source_commit')):'';
  const v=verifySource({identity,remote:server+'/'+ctx.repository+'.git',token,server,tempRoot:env.RUNNER_TEMP,workspace:env.GITHUB_WORKSPACE,checkout:mode==='checkout',expectedCommit:expected,expectedObject:mode==='checkout'?sha(input('source_object')):''});
  if(mode==='checkout'){
    assert(v.commit===expected,'Source differs from preflight commit');
    fs.appendFileSync(env.GITHUB_STATE,'checkout_path='+v.path+'\n'); output('source_path',v.path);output('source_commit',v.commit);return;
  }
  const p=plan(identity,v,{os:input('os_matrix'),prPolicy:input('pr_runner_policy'),
    linuxRunner:input('linux_runner')||input('linux_runner_default'),windowsRunner:input('windows_runner')||input('windows_runner_default'),
    interactiveWindowsRunner:input('interactive_windows_runner'),hostedSmoke:bool('hosted_smoke'),allowReleaseRunners:bool('allow_release_runners'),timeout:num('timeout_minutes'),retention:num('retention_days')});
  for(const [k,val] of Object.entries({matrix:p.matrix,required_stages:p.requiredStages,timeout_minutes:p.timeout,retention_days:p.retention,
    concurrency:p.concurrency,cancel_in_progress:p.cancelInProgress,source_commit:p.commit,source_object:v.object,tag_candidate:p.tagCandidate,trusted_runner:p.trustedRunner,smoke_runner:JSON.stringify(p.smokeRunner),control_runner:JSON.stringify(p.controlRunner)})) output(k,val);
}
try{main();}catch(e){console.error('Infrastructure validation failed: '+String(e.message).replace(/[\r\n]/g,' '));process.exitCode=1;}


