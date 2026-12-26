'use strict';
const fs=require('node:fs'),path=require('node:path');
for(const [value,base,pattern] of [[process.env.STATE_diagnostics_path,process.env.GITHUB_WORKSPACE,/^python-ci-[A-Za-z0-9_]+$/],[process.env.STATE_venv_path,process.env.RUNNER_TEMP,/^python-venv-[A-Za-z0-9_]+$/]]){
  if(!value)continue;
  const target=path.resolve(value),root=path.resolve(base);
  if(path.dirname(target)!==root||!pattern.test(path.basename(target))){console.error('Refusing unsafe cleanup path');process.exitCode=1;}
  else fs.rmSync(target,{recursive:true,force:true});
}
