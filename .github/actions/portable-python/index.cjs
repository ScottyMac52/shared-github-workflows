'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawnSync}=require('node:child_process');
const assert=(ok,m)=>{if(!ok)throw Error(m);};
function version(value){
  assert(/^3\.(?:1[1-9]|[2-9]\d)\.(?:0|[1-9]\d*)$/.test(value),'Exact supported CPython version required');
  return value;
}
function official(url,prefix){
  const u=new URL(url);
  assert(u.protocol==='https:'&&u.hostname==='api.nuget.org'&&!u.port&&!u.username&&!u.password&&u.pathname.startsWith(prefix),'Unexpected NuGet URL');
  return u.href;
}
async function get(url,prefix,max){
  const r=await fetch(official(url,prefix),{redirect:'error',signal:AbortSignal.timeout(120000)});
  assert(r.ok,'NuGet request failed: '+r.status);
  const chunks=[];let size=0;
  for await(const chunk of r.body){size+=chunk.length;assert(size<=max,'NuGet response exceeds limit');chunks.push(Buffer.from(chunk));}
  return Buffer.concat(chunks);
}
function checkPackage(meta,data,v){
  assert(String(meta.id).toLowerCase()==='python'&&meta.version===v&&String(meta.packageHashAlgorithm).toUpperCase()==='SHA512','NuGet catalog identity/hash algorithm mismatch');
  const expected=Buffer.from(String(meta.packageHash),'base64');
  const actual=crypto.createHash('sha512').update(data).digest();
  assert(expected.length===64&&crypto.timingSafeEqual(expected,actual),'CPython package digest mismatch');
}
async function main(){
  assert(process.platform==='win32','Portable CPython provisioning requires Windows');
  const v=version(process.env.INPUT_VERSION||'');
  const root=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'shared-cpython-'));
  fs.appendFileSync(process.env.GITHUB_STATE,'portable_path='+root+'\n');
  const registration=JSON.parse(await get('https://api.nuget.org/v3/registration5-gz-semver2/python/'+v+'.json','/v3/registration5-gz-semver2/',2*1024*1024));
  const leaf=typeof registration.catalogEntry==='string'?registration.catalogEntry:registration.catalogEntry?.['@id'];
  assert(typeof leaf==='string','Missing NuGet catalog leaf');
  const metadata=JSON.parse(await get(leaf,'/v3/catalog0/',4*1024*1024));
  const bytes=await get('https://api.nuget.org/v3-flatcontainer/python/'+v+'/python.'+v+'.nupkg','/v3-flatcontainer/python/',128*1024*1024);
  checkPackage(metadata,bytes,v);
  const archive=path.join(root,'python.zip');fs.writeFileSync(archive,bytes,{flag:'wx'});
  const result=spawnSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',path.join(__dirname,'extract.ps1'),'-Archive',archive,'-Root',root],{encoding:'utf8',windowsHide:true});
  assert(!result.error&&result.status===0,'Portable CPython archive extraction failed');
  fs.unlinkSync(archive);
  const python=path.join(root,'tools','python.exe');
  const probe=spawnSync(python,['-I','-c','import sys,ensurepip,venv,ssl,sqlite3; print(".".join(map(str,sys.version_info[:3]))); assert sys.maxsize > 2**32'],{encoding:'utf8',windowsHide:true});
  assert(!probe.error&&probe.status===0&&probe.stdout.trim()===v,'Portable Python exact version/architecture/modules check failed');
  fs.appendFileSync(process.env.GITHUB_OUTPUT,'python_path='+python+'\n');
  console.log('Verified official CPython '+v+' x64 against NuGet catalog SHA-512.');
}
if(require.main===module)main().catch(e=>{console.error('Portable CPython setup failed: '+e.message);process.exitCode=1;});
module.exports={version,official,checkPackage};
