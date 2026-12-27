'use strict';
const fs=require('node:fs'),crypto=require('node:crypto'),path=require('node:path');
const {assert}=require('../ci-infrastructure/policy.cjs');
const {safe,resolve,requireGates}=require('./identity.cjs');
const {assetNames,verifyPayload,fileRecord}=require('./payload.cjs');
function marker(repository,runId,id,records,name,notes){
  const data={repository,runId,commit:id.commit,object:id.object,tag:id.tag,version:id.version,kind:id.kind,name,notes:crypto.createHash('sha256').update(notes).digest('hex'),records};
  return '<!-- shared-release-v1:'+crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex')+' -->';
}
function selectDraft(releases,tag,expectedMarker,name,body,allowResume){
  const matches=releases.filter(r=>r.tag_name===tag);
  assert(matches.length<=1,'Multiple releases match tag');
  if(!matches.length)return null;
  const r=matches[0];
  assert(r.draft===true,'Public release exists; immutable');
  assert(allowResume&&r.name===name&&typeof r.body==='string'&&r.body===body&&r.body.endsWith(expectedMarker),'Existing draft is unrelated or resume is disabled');
  assert(Number.isSafeInteger(r.id)&&r.id>0,'Invalid draft ID');
  return r;
}
function missingAssets(assets,records){
  assert(Array.isArray(assets),'Invalid server asset list');
  const seen=new Set();
  for(const a of assets){
    const record=records.find(r=>r.path===a.name);
    assert(record&&!seen.has(a.name),'Unexpected or duplicate draft asset');
    assert(a.state==='uploaded'&&a.size===record.size&&a.digest==='sha256:'+record.sha256,'Draft asset is incomplete or does not match tested bytes; manual recovery required');
    seen.add(a.name);
  }
  return records.filter(r=>!seen.has(r.path));
}
function client(repo,token){
  assert(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)&&token,'Invalid API identity');
  const headers={Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'};
  async function call(method,url,body,allow404=false,binary=false){
    const r=await fetch(url,{method,headers:{...headers,...(body?{'Content-Type':binary?'application/octet-stream':'application/json'}:{})},body:body?(binary?body:JSON.stringify(body)):undefined,redirect:'error',signal:AbortSignal.timeout(binary?1200000:60000)});
    if(r.status===404&&allow404)return null;
    assert(r.ok,'GitHub '+method+' failed: HTTP '+r.status);
    return r.json();
  }
  const base='https://api.github.com/repos/'+repo;
  const request=(method,p,body,allow404=false)=>call(method,base+p,body,allow404);
  async function list(p){
    const all=[];
    for(let page=1;page<=100;page++){
      const data=await request('GET',p+'?per_page=100&page='+page);
      assert(Array.isArray(data),'Invalid GitHub collection');all.push(...data);
      if(data.length<100)return all;
    }
    throw Error('GitHub pagination limit exceeded; refusing mutation');
  }
  return {request,list,upload:(id,name,file)=>fs.openAsBlob(file).then(blob=>call('POST','https://uploads.github.com/repos/'+repo+'/releases/'+id+'/assets?name='+encodeURIComponent(name),blob,false,true))};
}
function signStates(o){
  assert(['disabled','optional','required'].includes(o.signing_mode),'Invalid signing mode');
  if(o.signing_mode==='disabled'){assert(!o.sign_result,'Unexpected signing result');return ['accepted'];}
  assert(o.sign_result==='success','Signing gate did not succeed');
  return o.signing_mode==='required'?['signed']:['signed','unsigned-authorized'];
}
// Obtain GitHub-generated notes before draft creation. On an explicitly
// authorized same-run recovery, retain the previously bound note body instead
// of re-generating text that could change as other releases/PRs change.
// selectDraft still independently recomputes and verifies the ownership marker.
async function publicationNotes(o,id,notes,api,releases,reverify){
  const generate=o.generate_release_notes??'false';
  assert(['true','false'].includes(generate),'Invalid generated release notes switch');
  if(generate==='false')return notes;
  assert(!o.notes_path&&notes==='','Generated notes cannot be combined with a notes file');
  assert(Array.isArray(releases),'Invalid release collection');
  const matches=releases.filter(r=>r.tag_name===id.tag);
  assert(matches.length<=1,'Multiple releases match tag');
  if(matches.length){
    const draft=matches[0];
    assert(draft.draft===true,'Public release exists; immutable');
    assert(o.allow_owned_draft_resume==='true'&&draft.name===o.release_name&&draft.target_commitish===id.commit&&typeof draft.body==='string','Existing draft is unrelated or resume is disabled');
    const suffix=/(?:^|\n\n)<!-- shared-release-v1:[a-f0-9]{64} -->$/.exec(draft.body);
    assert(suffix,'Existing draft lacks an ownership marker');
    return draft.body.slice(0,suffix.index);
  }
  await reverify();
  const generated=await api.request('POST','/releases/generate-notes',{tag_name:id.tag,target_commitish:id.commit});
  assert(generated&&typeof generated.body==='string','Invalid generated release notes response');
  return generated.body;
}
async function publish(o,id,dir,notes,api,reverify){
  requireGates(o,true);assert(id.eligible,'Release identity is not eligible');
  const names=assetNames(o);
  verifyPayload(dir,o,id,names,signStates(o));
  const records=names.all.map(n=>fileRecord(dir,n));
  assert(typeof o.release_name==='string'&&o.release_name.trim()===o.release_name&&o.release_name.length>0&&o.release_name.length<=200&&!/[\r\n]/.test(o.release_name),'Invalid release title');
  const releases=await api.list('/releases');
  notes=await publicationNotes(o,id,notes,api,releases,reverify);
  assert(typeof notes==='string'&&notes.length<=60000&&!notes.includes('<!-- shared-release-v1:'),'Invalid release notes');
  const m=marker(process.env.GITHUB_REPOSITORY,process.env.GITHUB_RUN_ID,id,records,o.release_name,notes);
  const body=notes+(notes?'\n\n':'')+m;
  const ref='/git/ref/tags/'+encodeURIComponent(id.tag);
  let draft=selectDraft(releases,id.tag,m,o.release_name,body,o.allow_owned_draft_resume==='true');
  if(draft){
    assert(draft.target_commitish===id.commit,'Owned draft target differs');
  }
  const initialTag=await api.request('GET',ref,undefined,true);
  if(id.kind==='manifest'){
    if(initialTag)assert(draft&&initialTag.object.type==='commit'&&initialTag.object.sha===id.commit,'Manifest tag already exists without matching owned draft');
  }else assert(initialTag&&initialTag.object.sha===id.object,'Release tag moved or missing');
  // No side effects before complete checks above and fresh source verification.
  await reverify();
  if(!draft){
    draft=await api.request('POST','/releases',{tag_name:id.tag,target_commitish:id.commit,name:o.release_name,body,draft:true,prerelease:/-/.test(id.version.split('+')[0])});
    assert(draft.draft===true&&draft.tag_name===id.tag&&draft.target_commitish===id.commit&&draft.body===body&&Number.isSafeInteger(draft.id),'Created draft identity mismatch');
  }
  const route='/releases/'+draft.id;
  for(const r of missingAssets(await api.list(route+'/assets'),records)){
    const created=await api.upload(draft.id,r.path,path.join(dir,r.path));
    missingAssets([created],[r]);
  }
  assert(missingAssets(await api.list(route+'/assets'),records).length===0,'Draft upload incomplete');
  await reverify();
  const fresh=await api.request('GET',route);
  assert(selectDraft([fresh],id.tag,m,o.release_name,body,true)?.id===draft.id&&fresh.target_commitish===id.commit,'Draft changed before finalization');
  if(id.kind==='manifest'){
    const existing=await api.request('GET',ref,undefined,true);
    if(!existing){
      const created=await api.request('POST','/git/refs',{ref:'refs/tags/'+id.tag,sha:id.commit});
      assert(created.object.type==='commit'&&created.object.sha===id.commit,'Created tag mismatch');
    }else assert(existing.object.type==='commit'&&existing.object.sha===id.commit,'Manifest tag moved');
  }else{
    const existing=await api.request('GET',ref);
    assert(existing.object.sha===id.object,'Release tag moved before finalization');
  }
  assert(missingAssets(await api.list(route+'/assets'),records).length===0,'Draft assets changed before finalization');
  const released=await api.request('PATCH',route,{draft:false});
  assert(released.draft===false&&released.tag_name===id.tag&&released.id===draft.id&&typeof released.html_url==='string'&&released.html_url.startsWith('https://github.com/'+process.env.GITHUB_REPOSITORY+'/releases/'),'Publication response mismatch');
  return released.html_url;
}
module.exports={marker,selectDraft,missingAssets,client,signStates,publish};
