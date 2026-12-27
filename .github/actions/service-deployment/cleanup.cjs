'use strict';
const fs=require('node:fs'),path=require('node:path');
for(const [value,base,pattern] of [[process.env.STATE_report_path,process.env.GITHUB_WORKSPACE,/^shared-deployment-[A-Za-z0-9]+$/],[process.env.STATE_state_path,process.env.RUNNER_TEMP,/^shared-deploy-state-[A-Za-z0-9]+$/]]){
  if(!value)continue;
  const p=path.resolve(value),root=path.resolve(base);
  if(path.dirname(p)!==root||!pattern.test(path.basename(p))){console.error('Refusing unsafe deployment cleanup');process.exitCode=1;}
  else fs.rmSync(p,{recursive:true,force:true});
}
