'use strict';
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const r=spawnSync(process.platform==='win32'?'python':'python3',[path.join(__dirname,'adapter.py')],{stdio:'inherit',windowsHide:true});
if(r.error)console.error('Unable to start provider Python runtime:',r.error.message);
process.exitCode=r.status===0?0:1;
