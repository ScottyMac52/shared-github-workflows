'use strict';
const fs=require('node:fs'),path=require('node:path');
if(process.env.STATE_payload_path){
  const target=path.resolve(process.env.STATE_payload_path),root=path.resolve(process.env.GITHUB_WORKSPACE);
  if(path.dirname(target)!==root||!/^shared-release-[A-Za-z0-9]+$/.test(path.basename(target))){console.error('Refusing unsafe payload cleanup');process.exitCode=1;}
  else fs.rmSync(target,{recursive:true,force:true});
}
