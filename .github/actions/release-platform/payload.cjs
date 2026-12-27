'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const {assert}=require('../ci-infrastructure/policy.cjs');
const {installerFilename,assertInstallerFilename}=require('../../../contracts/installer-naming.cjs');
const {relative,safe,childEnv,hook,requireGates}=require('./identity.cjs');
const metaName='release-metadata.json',manifestName='shared-ci-manifest.json';
function hash(file){
  const h=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buf=Buffer.alloc(1024*1024);
  try{let n;while((n=fs.readSync(fd,buf,0,buf.length,null)))h.update(buf.subarray(0,n));}finally{fs.closeSync(fd);}
  return h.digest('hex');
}
function fileRecord(dir,name){
  const file=safe(dir,name),size=fs.statSync(file).size;
  assert(size>0,'Empty payload file: '+name);return {path:name,size,sha256:hash(file)};
}
function fileName(s){
  relative(s);assert(!s.includes('/')&&![metaName,manifestName].includes(s.toLowerCase()),'Invalid public asset name');return s;
}
function assetNames(o,packaging=false){
  assert(o.installer_required===undefined||['true','false'].includes(o.installer_required),'Invalid installer policy');
  const installer=o.installer_required==='false'?'':installerFilename(o.project_name,o.release_version);
  if(o.installer_name)assert(installer&&assertInstallerFilename(o.project_name,o.release_version,o.installer_name),'Unexpected installer');
  const checksum=fileName(path.posix.basename(relative(o.checksum_manifest)));
  assert(!/\.exe$/i.test(checksum),'Invalid checksum name');
  const values=JSON.parse(packaging?o.non_installer_paths:o.non_installer_assets);
  assert(Array.isArray(values)&&values.length<=50,'Invalid asset allowlist');
  const assets=values.map(s=>fileName(packaging?path.posix.basename(relative(s)):s));
  assert(assets.every(n=>!/\.exe$/i.test(n)),'Other executable release assets forbidden; use portable ZIP');
  const payload=[...(installer?[installer]:[]),...assets];assert(payload.length>0,'Empty release asset allowlist');
  const all=[...payload,checksum];
  assert(new Set(all.map(n=>n.toLowerCase())).size===all.length,'Duplicate or colliding assets');
  return {installer,checksum,assets:payload.sort(),all:all.sort(),sources:values};
}
function acceptanceEvidence(o,names){
  if(!o.acceptance_evidence_path)return null;
  assert(o.acceptance_script,'Acceptance evidence requires a reviewed acceptance hook');
  const source=relative(o.acceptance_evidence_path),name=fileName(path.posix.basename(source));
  assert(/\.json$/i.test(name)&&!names.all.some(n=>n.toLowerCase()===name.toLowerCase()),'Invalid or colliding acceptance evidence asset');
  return {source,name};
}
function requireEvidenceAbsent(root,evidence){
  if(!evidence)return;
  try{fs.lstatSync(path.join(root,evidence.source));throw Error('Acceptance evidence already exists');}
  catch(e){if(e.code!=='ENOENT')throw e;}
}
function readEvidence(root,evidence,id){
  const file=safe(root,evidence.source);
  assert(fs.statSync(file).size>0&&fs.statSync(file).size<=1024*1024,'Acceptance evidence missing or oversized');
  const data=fs.readFileSync(file);
  assert(data.length>0&&data.length<=1024*1024,'Acceptance evidence missing or oversized');
  const receipt=JSON.parse(data.toString('utf8'));
  assert(receipt&&receipt.version===id.version&&receipt.sourceCommit===id.commit&&Array.isArray(receipt.checks)&&receipt.checks.length>0&&receipt.checks.every(c=>typeof c==='string'&&c.trim().length>0),'Acceptance evidence identity or checks missing');
  return data;
}
function identity(o,id,names,state,attempt=process.env.GITHUB_RUN_ATTEMPT){
  return {schema:1,repository:process.env.GITHUB_REPOSITORY,runId:process.env.GITHUB_RUN_ID,attempt,
    commit:id.commit,object:id.object,version:id.version,tag:id.tag,kind:id.kind,project:o.project_name,
    installer:names.installer,checksum:names.checksum,state,assets:names.all};
}
function checksumText(rows){return rows.map(x=>x.sha256+'  '+x.path+'\n').join('');}
function verifyChecksums(dir,names){
  const records=names.assets.map(n=>fileRecord(dir,n)),checksum=safe(dir,names.checksum);
  assert(fs.statSync(checksum).size<=65536,'Checksum manifest oversized');
  const actual=new Map();
  for(const line of fs.readFileSync(checksum,'utf8').replace(/\r\n/g,'\n').trimEnd().split('\n')){
    const m=/^([a-fA-F0-9]{64}) [ *](.+)$/.exec(line);
    assert(m&&!actual.has(m[2]),'Invalid or duplicate SHA256SUMS record');actual.set(m[2],m[1].toLowerCase());
  }
  assert(actual.size===records.length&&records.every(r=>actual.get(r.path)===r.sha256),'SHA256SUMS integrity mismatch');return records;
}
function exactFiles(dir,expected){
  const actual=fs.readdirSync(dir,{withFileTypes:true});
  assert(actual.length===expected.length&&actual.every(e=>e.isFile()&&!e.isSymbolicLink()&&expected.includes(e.name)),'Unexpected or missing artifact entries');
}
function verifyPayload(dir,o,id,names,states){
  exactFiles(dir,[...names.all,metaName,manifestName]);
  const m=JSON.parse(fs.readFileSync(safe(dir,manifestName),'utf8'));
  assert(m.schema===1&&m.commit===id.commit&&m.runId===process.env.GITHUB_RUN_ID&&/^[1-9]\d*$/.test(m.attempt)&&Number(m.attempt)<=Number(process.env.GITHUB_RUN_ATTEMPT),'Artifact provenance mismatch');
  const actual=[...names.all,metaName].sort().map(n=>fileRecord(dir,n));
  assert(JSON.stringify(m.files)===JSON.stringify(actual),'Artifact manifest file/digest mismatch');
  const meta=JSON.parse(fs.readFileSync(safe(dir,metaName),'utf8'));
  assert(states.includes(meta.state)&&JSON.stringify(meta)===JSON.stringify(identity(o,id,names,meta.state,m.attempt)),'Payload stage, identity or allowlist mismatch');
  verifyChecksums(dir,names);return {meta,actual};
}
function stage(dir,o,id,names,state){fs.writeFileSync(path.join(dir,metaName),JSON.stringify(identity(o,id,names,state),null,2)+'\n',{flag:'wx'});}
function envFor(o,id,names,root,payload,mode){
  return childEnv({CI_SOURCE_COMMIT:id.commit,RELEASE_VERSION:id.version,RELEASE_TAG:id.tag,PROJECT_NAME:o.project_name,
    SETUP_FILENAME:names.installer,CI_PAYLOAD_DIR:payload,CI_DESKTOP_MODE:mode,CI_WORKSPACE:root,
    PACKAGE_PROFILE:o.package_profile||'',APP_PROJECT:o.app_project||'',INSTALLER_SCRIPT:o.installer_script||'',
    CI_ACCEPTANCE_EVIDENCE_PATH:mode==='hosted-test'&&o.acceptance_evidence_path?path.join(root,relative(o.acceptance_evidence_path)):'',
    CHECKSUM_MANIFEST:o.checksum_manifest,INNO_SETUP_ISCC:o.windows_compiler_path||process.env.INNO_SETUP_ISCC||''});
}
function build(o,id,root,dir){
  requireGates(o);assert(['dotnet-inno','python-desktop','scripted'].includes(o.package_profile),'Invalid package profile');
  assert(o.package_script.endsWith('.ps1'),'Windows package hook must be PowerShell');
  if(o.app_project)safe(root,o.app_project);if(o.installer_script)safe(root,o.installer_script);
  const names=assetNames({...o,release_version:id.version},true);
  acceptanceEvidence(o,names);
  hook(root,o.package_script,envFor(o,id,names,root,dir,'build-only'),'Package hook failed');
  exactFiles(dir,[]);
  if(names.installer){
  const installerDir=safe(root,o.installer_output_dir,'dir');
  const installers=fs.readdirSync(installerDir,{withFileTypes:true}).filter(x=>/\.exe$/i.test(x.name));
  assert(installers.length===1&&installers[0].isFile()&&installers[0].name===names.installer,'Canonical installer missing or additional executable found');
  fs.copyFileSync(safe(installerDir,names.installer),path.join(dir,names.installer),fs.constants.COPYFILE_EXCL);
  }
  for(const s of names.sources)fs.copyFileSync(safe(root,s),path.join(dir,path.posix.basename(s)),fs.constants.COPYFILE_EXCL);
  const text=checksumText(names.assets.map(n=>fileRecord(dir,n)));
  if(fs.existsSync(path.join(root,relative(o.checksum_manifest)))){
    fs.copyFileSync(safe(root,o.checksum_manifest),path.join(dir,names.checksum),fs.constants.COPYFILE_EXCL);verifyChecksums(dir,names);
  }else fs.writeFileSync(path.join(dir,names.checksum),text,{flag:'wx'});
  stage(dir,o,id,names,'built');return names.installer;
}
function accept(o,id,root,dir){
  requireGates(o);const names=assetNames({...o,release_version:id.version},true);
  const before=verifyPayload(dir,o,id,names,['built']);
  const evidence=acceptanceEvidence(o,names);
  requireEvidenceAbsent(root,evidence);
  assert(o.acceptance_script||id.kind==='candidate','Release packaging requires a reviewed hosted acceptance hook');
  if(o.acceptance_script)hook(root,o.acceptance_script,envFor(o,id,names,root,dir,'hosted-test'),'Payload acceptance failed');
  const after=verifyPayload(dir,o,id,names,['built']);
  assert(JSON.stringify(before.actual)===JSON.stringify(after.actual),'Acceptance changed tested payload');
  const receipt=evidence?readEvidence(root,evidence,id):null;
  let accepted=names;
  if(evidence){
    fs.writeFileSync(path.join(dir,evidence.name),receipt,{flag:'wx'});
    accepted={...names,assets:[...names.assets,evidence.name].sort(),all:[...names.all,evidence.name].sort()};
    fs.writeFileSync(safe(dir,names.checksum),checksumText(accepted.assets.map(n=>fileRecord(dir,n))));
    verifyChecksums(dir,accepted);
  }
  fs.unlinkSync(safe(dir,manifestName));fs.unlinkSync(safe(dir,metaName));stage(dir,o,id,accepted,'accepted');return names.installer;
}
function signtool(){
  const root=path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Windows Kits','10','bin');
  const choices=fs.readdirSync(root).filter(x=>/^\d+\.\d+\.\d+\.\d+$/.test(x)).sort((a,b)=>b.localeCompare(a,undefined,{numeric:true}));
  for(const version of choices){const p=path.join(root,version,'x64','signtool.exe');if(fs.existsSync(p))return p;}
  throw Error('Windows SDK x64 signtool not found');
}
function sign(o,id,dir,certificate,password){
  requireGates(o,true);
  assert(['optional','required'].includes(o.signing_mode)&&o.signing_profile==='authenticode','Invalid signing policy');
  const names=assetNames(o);assert(names.installer,'Signing requires canonical installer');const before=verifyPayload(dir,o,id,names,['accepted']);
  assert(Boolean(certificate)===Boolean(password),'Incomplete signing credentials');
  assert(certificate||o.signing_mode==='optional','Required signing credentials missing');
  let state='unsigned-authorized';
  if(certificate){
    const bin=Buffer.from(certificate,'base64');assert(bin.length>0&&bin.length<=1024*1024,'Invalid signing certificate');
    const temp=fs.mkdtempSync(path.join(process.env.RUNNER_TEMP,'release-pfx-'));
    try{
      const pfx=path.join(temp,'cert.pfx');fs.writeFileSync(pfx,bin,{flag:'wx',mode:0o600});
      const exe=safe(dir,names.installer),tool=signtool();
      for(const args of [['sign','/fd','SHA256','/f',pfx,'/p',password,'/tr','https://timestamp.digicert.com','/td','SHA256',exe],['verify','/pa','/all',exe]]){
        const r=spawnSync(tool,args,{env:childEnv(),stdio:'ignore',windowsHide:true});assert(!r.error&&r.status===0,'Authenticode signing or verification failed');
      }
      state='signed';
    }finally{fs.rmSync(temp,{recursive:true,force:true});bin.fill(0);}
  }
  fs.unlinkSync(safe(dir,manifestName));fs.unlinkSync(safe(dir,metaName));
  assert(before.actual.filter(r=>names.assets.includes(r.path)&&r.path!==names.installer).every(r=>JSON.stringify(r)===JSON.stringify(fileRecord(dir,r.path))),'Signing modified a non-installer asset');
  if(state==='signed')fs.writeFileSync(safe(dir,names.checksum),checksumText(names.assets.map(n=>fileRecord(dir,n))));
  stage(dir,o,id,names,state);verifyChecksums(dir,names);return names.installer;
}
function validateArtifact(id,digest){
  assert(/^[1-9]\d{0,15}$/.test(id)&&Number.isSafeInteger(Number(id)),'Invalid artifact ID');
  assert(/^(?:sha256:)?[a-f0-9]{64}$/.test(digest),'Invalid artifact SHA256 digest');
}
function extract(raw,dir,artifactId,digest){
  validateArtifact(artifactId,digest);
  const list=fs.readdirSync(raw,{withFileTypes:true});
  assert(list.length===1&&list[0].isFile()&&!list[0].isSymbolicLink(),'Expected one raw artifact archive');
  const archive=path.join(raw,list[0].name);
  assert(hash(archive)===digest.replace(/^sha256:/,''),'Downloaded archive digest differs from upstream');
  const r=spawnSync(process.platform==='win32'?'python':'python3',['-I',path.join(__dirname,'extract.py'),archive,dir],{env:childEnv(),stdio:'inherit',windowsHide:true});
  assert(!r.error&&r.status===0,'Secure payload extraction failed');
}
// Copy only bounded, regular diagnostics from the verified detached checkout;
// never publish them as release payload or follow links/junctions.
function copyFailureDiagnostics(root,source,dest){
  relative(source);
  let dir;
  try{dir=safe(root,source,'dir');}catch(e){if(e.code==='ENOENT')return false;throw e;}
  let bytes=0,count=0;const selected=[];
  function visit(folder,prefix,depth){
    assert(depth<=12,'Diagnostics directory nesting limit');
    for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
      const name=prefix?prefix+'/'+entry.name:entry.name;
      relative(name);
      const file=path.join(folder,entry.name),st=fs.lstatSync(file);
      assert(++count<=1000&&!st.isSymbolicLink(),'Unsafe or excessive diagnostics entries');
      if(st.isDirectory())visit(file,name,depth+1);
      else{
        assert(st.isFile(),'Diagnostics must be regular files');
        bytes+=st.size;assert(bytes<=100*1024*1024,'Diagnostics size limit');
        selected.push({name,file});
      }
    }
  }
  visit(dir,'',0);if(!selected.length)return false;
  fs.mkdirSync(dest);
  for(const {name,file} of selected){
    const src=safe(dir,name),target=path.join(dest,name);
    assert(src===file,'Diagnostics source changed');
    fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(src,target,fs.constants.COPYFILE_EXCL);
  }
  return true;
}
module.exports={copyFailureDiagnostics,hash,fileRecord,assetNames,acceptanceEvidence,identity,checksumText,verifyChecksums,verifyPayload,build,accept,sign,extract,validateArtifact,metaName,manifestName};
