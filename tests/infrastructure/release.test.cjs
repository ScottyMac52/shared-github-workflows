'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const {version,selectReleaseVersion,releaseDecision,trustedCandidateRunner,packageRunner,relative,requireGates,run}=require(root+'/.github/actions/release-platform/identity.cjs');
const {copyFailureDiagnostics,assetNames,acceptanceEvidence,checksumText,fileRecord,verifyPayload,verifyChecksums,validateArtifact,identity,accept,sign}=require(root+'/.github/actions/release-platform/payload.cjs');
const {marker,selectDraft,missingAssets,signStates,publish}=require(root+'/.github/actions/release-platform/publish.cjs');
const {artifact}=require(root+'/.github/actions/ci-infrastructure/artifacts.cjs');
const id={commit:'a'.repeat(40),object:'b'.repeat(40),version:'1.1.0.0',tag:'v1.1.0.0',eligible:true,kind:'tag'};
const opts={project_name:'BIFROST VECTOR',release_version:id.version,release_tag:id.tag,installer_name:'bifrost_vector_setup_1.1.0.0.exe',checksum_manifest:'SHA256SUMS.txt',non_installer_assets:'["app.zip"]',quality_result:'success',package_result:'success',release_name:'BIFROST VECTOR',signing_mode:'disabled',allow_owned_draft_resume:'false'};
process.env.GITHUB_REPOSITORY='example/test';process.env.GITHUB_RUN_ID='42';process.env.GITHUB_RUN_ATTEMPT='1';
function fixture(t,state='accepted'){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'release-test-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const dir=path.join(root,'payload');fs.mkdirSync(dir);
  const names=assetNames(opts);
  for(const n of names.assets)fs.writeFileSync(path.join(dir,n),'fixture '+n);
  fs.writeFileSync(path.join(dir,names.checksum),checksumText(names.assets.map(n=>fileRecord(dir,n))));
  fs.writeFileSync(path.join(dir,'release-metadata.json'),JSON.stringify(identity(opts,id,names,state)));
  artifact({root,relative:'payload',name:'test',runId:'42',attempt:'1',retention:1,commit:id.commit});
  return {dir,names};
}
test('strict version policies, canonical name and unsafe paths',()=>{
  assert.equal(version('1.1.0.0','numeric-4'),'1.1.0.0');
  assert.equal(version('1.2.3-beta.1','repo-semver'),'1.2.3-beta.1');
  for(const v of ['v1.2.3','1.2.03','1.2','1.2.3.4.5','1.2.3-alpha'])assert.throws(()=>version(v,'numeric-3-or-4'));
  assert.throws(()=>version('1.2.3','numeric-4'));assert.throws(()=>version('1.2.3.4','numeric-3'));
  assert.equal(assetNames(opts).installer,'bifrost_vector_setup_1.1.0.0.exe');
  for(const p of ['../x','/absolute','dist/NUL.txt','dist/a.','dist\\x'])assert.throws(()=>relative(p));
  assert.throws(()=>assetNames({...opts,installer_name:'setup.exe'}));
  assert.throws(()=>assetNames({...opts,non_installer_assets:'["app.zip","APP.ZIP"]'}));
});
test('only verified tag or explicit trusted default-branch push is eligible',()=>{
  for(const [kind,eventName,trusted,allow,manifest,expected] of [['tag','push',false,false,false,true],['branch','push',true,true,true,true],['branch','workflow_dispatch',true,true,true,false],['branch','push',false,true,true,false],['branch','push',true,false,true,false],['pr','pull_request',true,true,true,false]])
    assert.equal(releaseDecision({kind,eventName,trusted},id.version,manifest,allow).eligible,expected);
});
test('quality, package and signing gates fail closed',()=>{
  for(const result of ['failure','skipped','cancelled',''])assert.throws(()=>requireGates({...opts,quality_result:result},true));
  assert.throws(()=>requireGates({...opts,package_result:'failure'},true));
  assert.throws(()=>signStates({...opts,signing_mode:'required',sign_result:'failure'}));
  assert.deepEqual(signStates({...opts,signing_mode:'required',sign_result:'success'}),['signed']);
  assert.throws(()=>validateArtifact('1,2','a'.repeat(64)));assert.throws(()=>validateArtifact('1','bad'));
});
test('payload and checksum integrity, exact allowlist, stage gating',t=>{
  const {dir,names}=fixture(t);
  assert.equal(verifyPayload(dir,opts,id,names,['accepted']).meta.state,'accepted');
  assert.throws(()=>verifyPayload(dir,opts,id,names,['signed']));
  fs.writeFileSync(path.join(dir,names.installer),'tampered');
  assert.throws(()=>verifyChecksums(dir,names));assert.throws(()=>verifyPayload(dir,opts,id,names,['accepted']));
});
test('draft never overwrites public or unrelated releases and requires exact uploaded hashes',()=>{
  const records=[{path:'app.zip',size:4,sha256:'a'.repeat(64)}],m=marker('example/test','42',id,records,'App','notes'),body='notes\n\n'+m;
  const draft={id:1,draft:true,tag_name:id.tag,name:'App',body};
  assert.throws(()=>selectDraft([{...draft,draft:false}],id.tag,m,'App',body,true));
  assert.throws(()=>selectDraft([{...draft,body:'unrelated'}],id.tag,m,'App',body,true));
  assert.throws(()=>selectDraft([draft],id.tag,m,'App',body,false));
  assert.equal(selectDraft([draft],id.tag,m,'App',body,true).id,1);
  assert.deepEqual(missingAssets([],records),records);
  const a={name:'app.zip',state:'uploaded',size:4,digest:'sha256:'+'a'.repeat(64)};
  assert.deepEqual(missingAssets([a],records),[]);
  for(const v of [{...a,digest:'bad'},{...a,state:'starter'},{...a,name:'other.zip'}])assert.throws(()=>missingAssets([v],records));
});
function apiMock(id,{publicRelease=false,uploadFails=false,generatedBody='Generated changes',generateFails=false}={}){
  const assets=[],calls=[];let draft=publicRelease?{id:5,tag_name:id.tag,draft:false}:null;
  const api={calls,failUpload:uploadFails,get draft(){return draft;},async list(p){return p==='/releases'?draft?[draft]:[]:assets;},
    async request(method,p,body){calls.push([method,p]);if(p.startsWith('/git/ref/'))return {object:{sha:id.object,type:'tag'}};
      if(method==='POST'&&p==='/releases/generate-notes'){assert.deepEqual(body,{tag_name:id.tag,target_commitish:id.commit});if(generateFails)throw Error('notes API failed');return {name:'Generated title',body:generatedBody};}
      if(method==='POST'&&p==='/releases'){draft={...body,id:5};return draft;}
      if(method==='PATCH'){draft={...draft,draft:false,html_url:'https://github.com/example/test/releases/tag/'+id.tag};return draft;}
      return draft;},
    async upload(_id,name,file){if(api.failUpload&&assets.length>=1)throw Error('mock upload failed');const entry={name,state:'uploaded',size:fs.statSync(file).size,digest:'sha256:'+require(root+'/.github/actions/release-platform/payload.cjs').hash(file)};assets.push(entry);return entry;}};
  return api;
}
test('publication transaction: checks first, draft uploads exact files then finalizes',async t=>{
  const {dir}=fixture(t),api=apiMock(id);
  const url=await publish(opts,id,dir,'notes',api,async()=>{});
  assert.match(url,/releases\/tag\/v1\.1\.0\.0$/);assert.equal(api.calls.filter(x=>x[0]==='PATCH').length,1);
});
test('publication refuses existing public release or failed upload without finalizing',async t=>{
  const {dir}=fixture(t);
  for(const setup of [{publicRelease:true},{uploadFails:true}]){
    const api=apiMock(id,setup);
    await assert.rejects(publish(opts,id,dir,'',api,async()=>{}));
    assert.ok(!api.calls.some(x=>x[0]==='PATCH'));
    if(setup.publicRelease)assert.ok(!api.calls.some(x=>x[0]==='POST'));
  }
});
test('source moving before publication prevents all mutations',async t=>{
  const {dir}=fixture(t),api=apiMock(id);
  await assert.rejects(publish(opts,id,dir,'',api,async()=>{throw Error('ref moved');}));
  assert.ok(!api.calls.some(x=>['POST','PATCH'].includes(x[0])));
});

test('same-run owned draft resumes completed subset without overwriting',async t=>{
  const {dir}=fixture(t),api=apiMock(id,{uploadFails:true});
  await assert.rejects(publish(opts,id,dir,'notes',api,async()=>{}));
  api.failUpload=false;
  const result=await publish({...opts,allow_owned_draft_resume:'true'},id,dir,'notes',api,async()=>{});
  assert.match(result,/v1\.1\.0\.0$/);
  assert.equal(api.calls.filter(x=>x[0]==='POST'&&x[1]==='/releases').length,1);
});
test('required and incomplete signing fail before touching payload',t=>{
  const {dir}=fixture(t);
  assert.throws(()=>sign({...opts,signing_mode:'required',signing_profile:'authenticode'},id,dir,'',''),/Required signing/);
  assert.throws(()=>sign({...opts,signing_mode:'optional',signing_profile:'authenticode'},id,dir,'certificate',''),/Incomplete signing/);
  assert.equal(verifyPayload(dir,opts,id,assetNames(opts),['accepted']).meta.state,'accepted');
});

test('generated notes are obtained before draft creation and bound to the exact payload',async t=>{
  const {dir,names}=fixture(t),api=apiMock(id);
  await publish({...opts,generate_release_notes:'true'},id,dir,'',api,async()=>{});
  const gen=api.calls.findIndex(x=>x[1]==='/releases/generate-notes');
  const create=api.calls.findIndex(x=>x[0]==='POST'&&x[1]==='/releases');
  assert.ok(gen>=0&&gen<create);
  const records=names.all.map(n=>fileRecord(dir,n));
  assert.equal(api.draft.name,opts.release_name);
  assert.equal(api.draft.body,'Generated changes\n\n'+marker('example/test','42',id,records,opts.release_name,'Generated changes'));
});
test('generated notes recover from an owned draft without regenerating or replacing notes/assets',async t=>{
  const {dir}=fixture(t),api=apiMock(id,{uploadFails:true});
  const o={...opts,generate_release_notes:'true'};
  await assert.rejects(publish(o,id,dir,'',api,async()=>{}),/mock upload failed/);
  const body=api.draft.body;
  api.failUpload=false;
  await publish({...o,allow_owned_draft_resume:'true'},id,dir,'',api,async()=>{});
  assert.equal(api.calls.filter(x=>x[1]==='/releases/generate-notes').length,1);
  assert.equal(api.calls.filter(x=>x[0]==='POST'&&x[1]==='/releases').length,1);
  assert.equal(api.draft.body,body);
});
test('generated notes reject modified draft notes even with resume enabled',async t=>{
  const {dir}=fixture(t),api=apiMock(id,{uploadFails:true});
  const o={...opts,generate_release_notes:'true'};
  await assert.rejects(publish(o,id,dir,'',api,async()=>{}),/mock upload failed/);
  api.draft.body=api.draft.body.replace('Generated changes','Modified changes');
  api.failUpload=false;
  await assert.rejects(publish({...o,allow_owned_draft_resume:'true'},id,dir,'',api,async()=>{}),/Existing draft is unrelated/);
  assert.ok(!api.calls.some(x=>x[0]==='PATCH'));
  assert.equal(api.calls.filter(x=>x[1]==='/releases/generate-notes').length,1);
});
test('generated note failures and conflicting inputs never create a draft',async t=>{
  const {dir}=fixture(t);
  for(const [setup,updates,notes] of [[{generateFails:true},{},''],[{generatedBody:null},{},''],[{publicRelease:true},{},''],[{}, {notes_path:'release/notes.md'},''],[{}, {},'file notes']]){
    const api=apiMock(id,setup);
    await assert.rejects(publish({...opts,generate_release_notes:'true',...updates},id,dir,notes,api,async()=>{}));
    assert.ok(!api.calls.some(x=>x[0]==='POST'&&x[1]==='/releases'));
    assert.ok(!api.calls.some(x=>x[0]==='PATCH'));
    if(setup.publicRelease||updates.notes_path||notes)assert.ok(!api.calls.some(x=>x[1]==='/releases/generate-notes'));
  }
});

test('tag authority is explicit; default policy rejects a tag/manifest mismatch',()=>{
  const tagged={kind:'tag',ref:'refs/tags/v1.6.1.0'};
  assert.equal(selectReleaseVersion(tagged,'1.6.1.0','numeric-4'),'1.6.1.0');
  assert.equal(selectReleaseVersion(tagged,'','numeric-4'),'1.6.1.0');
  assert.throws(()=>selectReleaseVersion(tagged,'1.6.0.0','numeric-4'),/Tag and manifest version differ/);
  assert.equal(selectReleaseVersion(tagged,'1.6.0.0','numeric-4','tag-authoritative'),'1.6.1.0');
});
test('tag authority preserves manifest authority for branches and all version syntax checks',()=>{
  const branch={kind:'branch',ref:'refs/heads/main'};
  const tagged={kind:'tag',ref:'refs/tags/v1.6.1.0'};
  for(const mode of ['require-match','tag-authoritative']){
    assert.equal(selectReleaseVersion(branch,'1.6.0.0','numeric-4',mode),'1.6.0.0');
    assert.throws(()=>selectReleaseVersion(branch,'1.6.0','numeric-4',mode));
    assert.throws(()=>selectReleaseVersion(tagged,'not-a-version','numeric-4',mode));
    assert.throws(()=>selectReleaseVersion({...tagged,ref:'refs/tags/v1.6.1'},'1.6.0.0','numeric-4',mode));
  }
  assert.throws(()=>selectReleaseVersion(tagged,'1.6.0.0','numeric-4','unknown'),/Invalid tag manifest policy/);
});

const acceptanceOptions={...opts,non_installer_paths:'["dist/app.zip"]',acceptance_script:'accept.cjs',acceptance_evidence_path:'TEST-EVIDENCE.json'};
function evidenceHook(repo,extra=''){
  fs.writeFileSync(path.join(repo,'accept.cjs'),"const fs=require('node:fs');const p=require('node:path');"+extra+"fs.writeFileSync(process.env.CI_ACCEPTANCE_EVIDENCE_PATH,JSON.stringify({version:process.env.RELEASE_VERSION,sourceCommit:process.env.CI_SOURCE_COMMIT,checks:['portable startup','installed payload']}));");
}
test('hosted acceptance evidence is appended only after exact tested bytes are verified',t=>{
  const {dir,names}=fixture(t,'built'),repo=path.dirname(dir);
  const before=names.assets.map(n=>fileRecord(dir,n));
  evidenceHook(repo);
  assert.equal(accept(acceptanceOptions,id,repo,dir),names.installer);
  assert.deepEqual(names.assets.map(n=>fileRecord(dir,n)),before);
  const finalOpts={...opts,non_installer_assets:'["app.zip","TEST-EVIDENCE.json"]'},finalNames=assetNames(finalOpts);
  artifact({root:repo,relative:'payload',name:'accepted',runId:'42',attempt:'1',retention:1,commit:id.commit});
  assert.equal(verifyPayload(dir,finalOpts,id,finalNames,['accepted']).meta.state,'accepted');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'TEST-EVIDENCE.json'),'utf8')).sourceCommit,id.commit);
});
test('acceptance evidence rejects source collisions and absent acceptance hooks',()=>{
  const names=assetNames(opts);
  for(const overrides of [{acceptance_evidence_path:'../bad.json'},{acceptance_evidence_path:'app.zip'},{acceptance_evidence_path:'release-metadata.json'},{acceptance_script:''}]){
    assert.throws(()=>acceptanceEvidence({...acceptanceOptions,...overrides},names));
  }
});
test('acceptance evidence missing, stale or invalid identity prevents accepted payload',t=>{
  for(const mode of ['missing','stale','wrong-source']){
    const {dir}=fixture(t,'built'),repo=path.dirname(dir);
    if(mode==='stale'){evidenceHook(repo);fs.writeFileSync(path.join(repo,'TEST-EVIDENCE.json'),'stale');}
    else if(mode==='missing')fs.writeFileSync(path.join(repo,'accept.cjs'),'process.exit(0);');
    else fs.writeFileSync(path.join(repo,'accept.cjs'),"require('node:fs').writeFileSync(process.env.CI_ACCEPTANCE_EVIDENCE_PATH,JSON.stringify({version:process.env.RELEASE_VERSION,sourceCommit:'wrong',checks:['checked']}));");
    assert.throws(()=>accept(acceptanceOptions,id,repo,dir));
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'release-metadata.json'),'utf8')).state,'built');
    assert.ok(!fs.existsSync(path.join(dir,'TEST-EVIDENCE.json')));
  }
});
test('acceptance evidence cannot legitimize mutation of the tested payload',t=>{
  const {dir}=fixture(t,'built'),repo=path.dirname(dir);
  evidenceHook(repo,"fs.writeFileSync(p.join(process.env.CI_PAYLOAD_DIR,'app.zip'),'tampered');");
  assert.throws(()=>accept(acceptanceOptions,id,repo,dir),/manifest file\/digest mismatch/);
  assert.ok(!fs.existsSync(path.join(dir,'TEST-EVIDENCE.json')));
});


test('candidate routing permits only opt-in verified trusted default-branch builds',()=>{
  const {identify}=require(root+'/.github/actions/ci-infrastructure/policy.cjs');
  const commit='a'.repeat(40),repo='example/test',branch='main';
  const base={repository:repo,ref:'refs/heads/main',sha:commit,actor:'maintainer',triggeringActor:'maintainer',eventName:'workflow_dispatch',event:{repository:{full_name:repo,default_branch:branch,private:false},sender:{login:'maintainer',type:'User'}}};
  const identified=ctx=>({...identify(ctx,branch),eventName:ctx.eventName});
  const trusted=identified(base),runner=['self-hosted','Windows','X64'];
  const opted={candidate:true,allowCandidate:true,allowRelease:false};
  assert.equal(trustedCandidateRunner(trusted,true,true),true);
  assert.deepEqual(packageRunner(trusted,runner,opted),runner);
  assert.equal(packageRunner(trusted,runner,{...opted,allowCandidate:false}),'windows-latest');
  assert.throws(()=>packageRunner(trusted,'windows-latest',opted),/configured self-hosted/);
  const push=identified({...base,eventName:'push',event:{...base.event,ref:base.ref,after:commit,deleted:false,forced:false}});
  assert.deepEqual(packageRunner(push,runner,opted),runner);
  const cases=[
    identified({...base,ref:'refs/heads/feature'}),
    identified({...base,actor:'dependabot[bot]'}),
    identified({...base,triggeringActor:'github-actions[bot]'}),
    identified({...base,event:{...base.event,sender:{login:'ci',type:'Bot'}}}),
    identified({...base,eventName:'push',event:{...base.event,ref:base.ref,after:commit,deleted:false,forced:true}}),
    {kind:'pr',trusted:true,ref:'refs/pull/1/merge',defaultBranch:branch,eventName:'pull_request'},
    {kind:'tag',trusted:true,ref:'refs/tags/v1.2.3',defaultBranch:branch,eventName:'push'}
  ];
  for(const i of cases)assert.equal(packageRunner(i,runner,opted),'windows-latest');
  assert.equal(packageRunner(trusted,runner,{...opted,candidate:false}),'windows-latest');
  assert.deepEqual(packageRunner(trusted,runner,{...opted,candidate:false,allowRelease:true}),runner);
});


test('acceptance failure diagnostics copy only bounded regular checkout files',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'acceptance-diagnostics-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const source=path.join(dir,'source');fs.mkdirSync(source);
  const dest=path.join(dir,'target'),diagnostics=path.join(source,'diagnostics');fs.mkdirSync(diagnostics);fs.mkdirSync(path.join(diagnostics,'case1'));
  fs.writeFileSync(path.join(diagnostics,'case1','comparison.png'),'fixture');
  assert.equal(copyFailureDiagnostics(source,'missing',dest),false);
  assert.equal(copyFailureDiagnostics(source,'diagnostics',dest),true);
  assert.equal(fs.readFileSync(path.join(dest,'case1','comparison.png'),'utf8'),'fixture');
  assert.throws(()=>copyFailureDiagnostics(source,'../outside',path.join(dir,'bad')));
  fs.mkdirSync(path.join(source,'empty'));assert.equal(copyFailureDiagnostics(source,'empty',path.join(dir,'empty')),false);
  fs.symlinkSync(diagnostics,path.join(source,'linked'),'junction');
  assert.throws(()=>copyFailureDiagnostics(source,'linked',path.join(dir,'linked')));
});

test('authorized PR candidate routing never authorizes publication',()=>{
  const i={kind:'pr',eventName:'pull_request',authorizedPr:true,trusted:false,ref:'refs/pull/1/merge',defaultBranch:'main'};
  const r=['self-hosted','Windows','X64'], o={candidate:true,allowCandidate:true,allowRelease:false,prPolicy:'authorized-same-repo'};
  assert.deepEqual(packageRunner(i,r,o),r);
  assert.equal(packageRunner({...i,authorizedPr:false},r,o),'windows-latest');
  assert.equal(packageRunner(i,r,{...o,prPolicy:'all-hosted'}),'windows-latest');
  assert.throws(()=>packageRunner(i,'windows-latest',o),/configured self-hosted/);
  assert.equal(releaseDecision(i,'1.2.3',true,true).eligible,false);
});

test('release hook launch and nonzero exit retain actionable diagnostics',()=>{
  assert.throws(()=>run('provider-nonexistent-release-tool-5ae5a2',[],root,{},'Package hook failed'),/Package hook failed: ENOENT/);
  assert.throws(()=>run(process.execPath,['-e','process.exit(17)'],root,process.env,'Package hook failed'),/Package hook failed: exit 17/);
});
