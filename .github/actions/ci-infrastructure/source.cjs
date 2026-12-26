'use strict';
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {assert,sha}=require('./policy.cjs');
function gitEnv(token,server) {
  const env={...process.env};
  for(const k of Object.keys(env)) if(/^GIT_/i.test(k)) delete env[k];
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL: server ? 'https' : 'file',GIT_CONFIG_COUNT:token?'3':'2',
    GIT_CONFIG_KEY_0:'core.hooksPath',GIT_CONFIG_VALUE_0:process.platform==='win32'?'NUL':'/dev/null',
    GIT_CONFIG_KEY_1:'credential.helper',GIT_CONFIG_VALUE_1:''});
  if(token){env.GIT_CONFIG_KEY_2='http.'+server+'/.extraheader';env.GIT_CONFIG_VALUE_2='AUTHORIZATION: basic '+Buffer.from('x-access-token:'+token).toString('base64');}
  return env;
}
function git(cwd,env,args,allowFailure=false){
  const r=spawnSync('git',args,{cwd,env,encoding:'utf8',windowsHide:true,maxBuffer:1024*1024});
  if(r.error) throw r.error;
  // Git stderr may contain remote-controlled text or credentials; do not emit.
  if(r.status!==0&&!allowFailure) throw Error('Git failed: '+args[0]+' (exit '+r.status+')'+(env.GIT_ALLOW_PROTOCOL==='file'?': '+r.stderr:''));
  return {status:r.status,out:r.stdout.trim()};
}
function verifySource({identity,remote,token='',server='',tempRoot=os.tmpdir(),workspace,checkout=false,expectedCommit='',expectedObject=''}){
  const cwd=fs.mkdtempSync(path.join(checkout?workspace:tempRoot,'shared-ci-'));
  const env=gitEnv(token,server);
  let keep=false;
  try{
    const i=identity; sha(i.expected);
    git(cwd,env,['init','--quiet','--object-format='+ (i.expected.length===64?'sha256':'sha1')]);
    git(cwd,env,['remote','add','origin',remote]);
    git(cwd,env,['fetch','--quiet','--no-tags','--no-recurse-submodules','origin','+'+i.ref+':refs/provider/source']);
    const object=sha(git(cwd,env,['rev-parse','refs/provider/source']).out);
    const commit=sha(git(cwd,env,['rev-parse','refs/provider/source^{commit}']).out);
    assert(commit===i.expected || (i.kind==='tag'&&object===i.expected),'Advertised ref moved or mismatched expected source');
    let onDefault=false;
    if(i.kind==='tag'){
      assert(i.tagObject===object||i.tagObject===commit,'Tag event object mismatch');
      git(cwd,env,['fetch','--quiet','--no-tags','--no-recurse-submodules','origin','+refs/heads/'+i.defaultBranch+':refs/provider/default']);
      onDefault=git(cwd,env,['merge-base','--is-ancestor',commit,'refs/provider/default'],true).status===0;
      assert(onDefault,'Tag commit is not on the trusted default branch');
    }
    if(checkout){
      assert(commit===expectedCommit && (!expectedObject||object===expectedObject),'Source differs from preflight commit or ref object');
      git(cwd,env,['checkout','--quiet','--detach',commit]);
      assert(git(cwd,env,['rev-parse','HEAD']).out===commit,'Checked-out commit mismatch');
      keep=true;
    }
    return {commit,object,ref:i.ref,onDefault,path:checkout?cwd:''};
  } finally {if(!keep) fs.rmSync(cwd,{recursive:true,force:true});}
}
module.exports={verifySource};




