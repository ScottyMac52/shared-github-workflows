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

const report=process.env.STATE_report_path;
if(report){
  const root=path.resolve(process.env.GITHUB_WORKSPACE), target=path.resolve(report);
  if(path.dirname(target)!==root||!/^shared-report-[A-Za-z0-9]+$/.test(path.basename(target))){
    console.error('Refusing unsafe report cleanup path');process.exitCode=1;
  } else fs.rmSync(target,{recursive:true,force:true});
}
