'use strict';
const {spawnSync}=require('node:child_process'),path=require('node:path');
const operation=process.env.INPUT_OPERATION;
const python=process.env.INPUT_PYTHON_PATH|| (process.platform==='win32'?'python':'python3');
if(operation==='run'&&process.platform==='win32'&&!process.env.INPUT_PYTHON_PATH){
  console.error('Verified portable Windows Python is required');process.exitCode=1;
} else{
  const r=spawnSync(python,[path.join(__dirname,'python_adapter.py')],{stdio:'inherit',windowsHide:true,env:{...process.env,PROVIDER_NODE_EXECUTABLE:process.execPath}});
  if(r.error)console.error('Unable to start provider Python runtime:',r.error.message);
  process.exitCode=r.status===0?0:1;
}
