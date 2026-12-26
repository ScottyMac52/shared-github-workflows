'use strict';
const fs=require('node:fs'),path=require('node:path');
const p=process.env.STATE_portable_path;
if(p){
  const root=path.resolve(process.env.RUNNER_TEMP),target=path.resolve(p);
  if(path.dirname(target)!==root||!/^shared-cpython-[A-Za-z0-9_]+$/.test(path.basename(target))){
    console.error('Refusing unsafe portable Python cleanup path');process.exitCode=1;
  }else fs.rmSync(target,{recursive:true,force:true});
}
