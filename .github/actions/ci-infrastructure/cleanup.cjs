'use strict';
const fs=require('node:fs');
const path=require('node:path');
const p=process.env.STATE_checkout_path;
if(p){
  const root=path.resolve(process.env.GITHUB_WORKSPACE);
  const target=path.resolve(p);
  if(path.dirname(target)!==root||!/^shared-ci-[A-Za-z0-9]+$/.test(path.basename(target))) {
    console.error('Refusing unsafe cleanup path'); process.exitCode=1;
  } else fs.rmSync(target,{recursive:true,force:true});
}
