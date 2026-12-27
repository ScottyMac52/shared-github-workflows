// Disposable file-backed mock service: no port, supervisor, install or system changes.
import fs from 'node:fs';
import path from 'node:path';
const env=process.env;
const cfg=JSON.parse(env.CI_DEPLOY_CONFIG);
const root=env.CI_WORKSPACE;
const pointer=path.join(root,'mock-pointer.json');
if(!path.basename(root).startsWith('deploy-fixture-'))throw Error('Fixture must run only inside a disposable test directory');
const read=()=>JSON.parse(fs.readFileSync(pointer,'utf8'));
const write=value=>{const staged=pointer+'.new';fs.writeFileSync(staged,JSON.stringify(value));fs.renameSync(staged,pointer);};
const next={version:env.RELEASE_VERSION,commit:env.RELEASE_COMMIT};
const same=(a,b)=>a.version===b.version&&a.commit===b.commit;
const base={schema:1,target:env.DEPLOY_TARGET,operation:env.DEPLOY_OPERATION,version:next.version,commit:next.commit,tag:env.RELEASE_TAG};
function receipt(outcome,health,rollback='not-needed',rollbackHealth='not-needed'){
  fs.writeFileSync(env.DEPLOY_RESULT_PATH,JSON.stringify({...base,outcome,health,rollback,rollbackHealth}),{flag:'wx'});
}
function failed(){process.exitCode=1;}
export function execute(integrated=false){
  const phase=env.DEPLOY_OPERATION,scenario=cfg.scenario||'success';
  if(phase==='deploy'){
    const old=read();
    if(old.version.split('.').map(Number).reduce((a,b)=>a*1000+b,0)>next.version.split('.').map(Number).reduce((a,b)=>a*1000+b,0)||(old.version===next.version&&!same(old,next))){
      receipt('deferred','unknown');failed();return;
    }
    fs.writeFileSync(env.DEPLOY_STATE_PATH,JSON.stringify(old),{flag:'wx'});
    const already=same(old,next);
    if(!already)write(next);
    if(integrated){
      if(scenario==='unhealthy'||scenario==='rollback-failure'){
        if(scenario==='rollback-failure'){receipt('rollback-failed','failed','failed','failed');failed();return;}
        write(old);receipt('rolled-back','failed','restored',same(read(),old)?'passed':'failed');failed();return;
      }
      receipt(already?'already-current':'applied',same(read(),next)?'passed':'failed');return;
    }
    if(scenario==='deploy-failure'){receipt('failed','unknown','unknown','unknown');failed();return;}
    receipt(already?'already-current':'applied','pending');return;
  }
  if(phase==='health'){
    if(scenario==='unhealthy'||scenario==='rollback-failure'){receipt('failed','failed','unknown','unknown');failed();return;}
    receipt(same(read(),next)?'healthy':'failed',same(read(),next)?'passed':'failed');return;
  }
  if(phase==='rollback'){
    if(scenario==='rollback-failure'){receipt('rollback-failed','failed','failed','failed');failed();return;}
    const previous=JSON.parse(fs.readFileSync(env.DEPLOY_STATE_PATH,'utf8'));write(previous);
    receipt('restored','failed','restored',same(read(),previous)?'passed':'failed');return;
  }
  throw Error('Unknown fixture phase');
}
