'use strict';
const fs=require('node:fs');
const path=require('node:path');
const p=process.env.STATE_diagnostics_path;
if(p){
  const root=path.resolve(process.env.GITHUB_WORKSPACE),target=path.resolve(p);
  if(path.dirname(target)!==root||!/^dotnet-ci-[A-Za-z0-9_]+$/.test(path.basename(target))){
    console.error('Refusing unsafe diagnostic cleanup path');process.exitCode=1;
  }else fs.rmSync(target,{recursive:true,force:true});
}
