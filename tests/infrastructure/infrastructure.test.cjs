'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {identify,plan,runner,gate}=require('../../.github/actions/ci-infrastructure/policy.cjs');
const {verifySource}=require('../../.github/actions/ci-infrastructure/source.cjs');
const {artifact}=require('../../.github/actions/ci-infrastructure/artifacts.cjs');
const repo='owner/project',commit='a'.repeat(40),obj='b'.repeat(40);
const repository={full_name:repo,default_branch:'main',private:false};
const baseline={repository:repo,sha:commit,actor:'alice',triggeringActor:'alice'};
const branch=(ref='main',eventName='push')=>({...baseline,ref:'refs/heads/'+ref,eventName,event:{repository,ref:'refs/heads/'+ref,after:commit,deleted:false,forced:false,sender:{login:'alice'}}});
const pr=(changes={})=>({...baseline,ref:'refs/pull/12/merge',eventName:'pull_request',event:{repository,number:12,pull_request:{head:{repo:{full_name:repo},sha:commit},base:{repo:{full_name:repo},ref:'main'},user:{login:'alice'},author_association:'MEMBER',...changes}}});
const tag=()=>({...baseline,ref:'refs/tags/v1.0.0',eventName:'push',event:{repository,ref:'refs/tags/v1.0.0',before:'0'.repeat(40),after:obj,created:true,deleted:false,forced:false}});
const opts={os:'both',prPolicy:'all-hosted',linuxRunner:'["self-hosted","Linux","X64"]',windowsRunner:'{"group":"release","labels":["self-hosted","Windows","X64"]}',hostedSmoke:true,allowReleaseRunners:false,timeout:30,retention:7};
const route=(ctx,o={},v={})=>{const i=identify(ctx,'main',o.trustedActors);return plan(i,{commit,ref:i.ref,onDefault:true,...v},{...opts,...o});};
const matrix=p=>p.matrix.include.map(x=>x.runner);
test('trusted main selects OS-specific labels and separate hosted smoke',()=>{const p=route(branch());assert.deepEqual(matrix(p),[['self-hosted','Linux','X64'],{group:'release',labels:['self-hosted','Windows','X64']},'windows-latest']);assert.deepEqual(p.matrix.include.map(x=>x.shell),['bash','pwsh','pwsh']);});
test('public PR always hosted, including opt-in',()=>assert.deepEqual(matrix(route(pr(),{prPolicy:'untrusted-hosted'})),['ubuntu-latest','windows-latest','windows-latest']));
test('fork PR hosted',()=>assert.equal(matrix(route(pr({head:{repo:{full_name:'other/project'},sha:commit}})))[0],'ubuntu-latest'));
test('private same-repo PR defaults hosted, opt-in only',()=>{const p=pr();p.event.repository={...repository,private:true};assert.equal(matrix(route(p))[0],'ubuntu-latest');assert.deepEqual(matrix(route(p,{prPolicy:'untrusted-hosted'}))[0],['self-hosted','Linux','X64']);});
test('Dependabot PR remains hosted on maintainer rerun',()=>{const p=pr({user:{login:'dependabot[bot]',type:'Bot'}});p.event.repository={...repository,private:true};assert.equal(matrix(route(p,{prPolicy:'untrusted-hosted'}))[0],'ubuntu-latest');});
test('non-main dispatch and branch push hosted',()=>{for(const e of ['push','workflow_dispatch'])assert.equal(matrix(route(branch('experiment',e)))[0],'ubuntu-latest');});
test('bot main push hosted',()=>assert.equal(matrix(route({...branch(),actor:'dependabot[bot]'}))[0],'ubuntu-latest'));
test('tag candidate requires explicit configured runner opt-in, never cancels',()=>{assert.equal(matrix(route(tag()))[0],'ubuntu-latest');const p=route(tag(),{allowReleaseRunners:true});assert.equal(p.tagCandidate,true);assert.equal(p.cancelInProgress,false);assert.deepEqual(matrix(p)[0],['self-hosted','Linux','X64']);});
test('off-main tag fails',()=>assert.throws(()=>route(tag(),{},{onDefault:false}),/default branch/));
test('moved/deleted/forced tag rejected',()=>{for(const patch of [{created:false},{deleted:true},{forced:true},{before:commit}]){const t=tag();Object.assign(t.event,patch);assert.throws(()=>route(t),/new tag/);}});
test('untrusted tag actor rejected',()=>assert.throws(()=>route({...tag(),actor:'dependabot[bot]'}),/trusted/));
test('wrong default, unsupported event, wrong PR ref rejected',()=>{assert.throws(()=>identify(branch(),'master'));assert.throws(()=>route({...branch(),eventName:'pull_request_target'}));assert.throws(()=>route({...pr(),ref:'refs/heads/main'}));});
test('wrong verified source rejected',()=>assert.throws(()=>route(branch(),{},{commit:obj}),/Unverified/));
test('strict runner and bounded typed options',()=>{for(const value of ['"windows-latest"','["self-hosted"]','{"group":"foo","labels":["Windows"]}','["self-hosted","Linux","windows-latest"]','{"group":"foo","labels":["Linux"],"extra":true}'])assert.throws(()=>runner(value,'linux'));for(const o of [{timeout:0},{retention:91},{os:'macos'},{prPolicy:'anything'}])assert.throws(()=>route(branch(),o));});
test('optional stages omitted, hosted-only configuration',()=>assert.deepEqual(route(branch(),{os:'windows',hostedSmoke:false,windowsRunner:''}).requiredStages,['windows']));
test('required gates fail closed on missing/skipped/failure/cancelled',()=>{assert.equal(gate(['matrix','smoke'],{matrix:{result:'success'},smoke:{result:'success'}}),true);for(const x of ['skipped','failure','cancelled',''])assert.throws(()=>gate(['matrix'],{matrix:{result:x}}));assert.throws(()=>gate(['matrix'],{}));assert.throws(()=>gate([],{}));});
function git(cwd,...args){return execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
for(const format of ['sha1','sha256']) test('real Git '+format+' branch, advertised PR, lightweight/annotated tag, moved tag, off-main tag, detached checkout',()=>{
  const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'infra-test-'));
  try{
    const remote=path.join(tmp,'remote');fs.mkdirSync(remote);
    git(remote,'init','--object-format='+format,'-b','main');git(remote,'config','user.name','Test');git(remote,'config','user.email','test@example.invalid');
    fs.writeFileSync(path.join(remote,'a.txt'),'one');git(remote,'add','.');git(remote,'commit','-m','first');const first=git(remote,'rev-parse','HEAD');
    git(remote,'update-ref','refs/pull/12/merge',first);git(remote,'update-ref','refs/pull/12/head',first);git(remote,'tag','v1.0.0');git(remote,'tag','-a','v2.0.0','-m','annotated');
    const annotated=git(remote,'rev-parse','refs/tags/v2.0.0');
    const go=(kind,ref,expected=first,tagObject='',checkout=false)=>{const bundle=path.join(tmp,'source.bundle');if(fs.existsSync(bundle))fs.unlinkSync(bundle);git(remote,'bundle','create',bundle,'--all');return verifySource({identity:{kind,ref,expected,tagObject,defaultBranch:'main'},remote:bundle,tempRoot:tmp,workspace:tmp,checkout,expectedCommit:first});};
    for(const ref of ['refs/heads/main','refs/pull/12/merge','refs/pull/12/head'])assert.equal(go(ref.includes('/pull/')?'pr':'branch',ref).commit,first);
    assert.equal(go('tag','refs/tags/v1.0.0',first,first).onDefault,true);assert.equal(go('tag','refs/tags/v2.0.0',first,annotated).object,annotated);
    assert.equal(go('tag','refs/tags/v2.0.0',annotated,annotated).commit,first);
    const checkout=go('branch','refs/heads/main',first,'',true);assert.equal(fs.readFileSync(path.join(checkout.path,'a.txt'),'utf8'),'one');assert.equal(git(checkout.path,'rev-parse','HEAD'),first);
    git(remote,'checkout','-b','other');fs.writeFileSync(path.join(remote,'a.txt'),'two');git(remote,'commit','-am','second');const second=git(remote,'rev-parse','HEAD');git(remote,'tag','v3.0.0');
    assert.throws(()=>go('tag','refs/tags/v3.0.0',second,second),/not on/);
    git(remote,'tag','-f','v1.0.0');assert.throws(()=>go('tag','refs/tags/v1.0.0',first,first),/moved/);
  }finally{fs.rmSync(tmp,{recursive:true,force:true});}
});
test('artifact manifest preserves hashes, sizes and immutable attempt names',()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'artifact-'));try{fs.mkdirSync(path.join(root,'results'));fs.writeFileSync(path.join(root,'results','test.xml'),'abc');const a=artifact({root,relative:'results',name:'quality-linux',runId:'12',attempt:'2',retention:7,commit});assert.equal(a.name,'quality-linux-12-2');assert.equal(a.manifest.files[0].sha256,'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');assert.equal(a.manifest.files[0].size,3);assert.throws(()=>artifact({root,relative:'results',name:'quality-linux',runId:'12',attempt:'2',retention:7,commit}),/Reserved/);assert.throws(()=>artifact({root,relative:'../results',name:'quality-linux',runId:'12',attempt:'2',retention:7,commit}),/Unsafe/);}finally{fs.rmSync(root,{recursive:true,force:true});}});
test('missing and hidden artifact files fail closed',()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'artifact-'));try{fs.mkdirSync(path.join(root,'results'));const args={root,relative:'results',name:'quality',runId:'1',attempt:'1',retention:0,commit};assert.throws(()=>artifact(args),/no files/);fs.writeFileSync(path.join(root,'results','.hidden'),'test');assert.throws(()=>artifact(args),/Unsafe/);}finally{fs.rmSync(root,{recursive:true,force:true});}});


test('authorized same-repo public PR requires exact actor, sender and author IDs; no fallback',()=>{
  const identities='{"alice":10,"builder[bot]":20}';
  const o={prPolicy:'authorized-same-repo',trustedActors:identities};
  const context=(login,id)=>{const p=pr({user:{login,id},head:{repo:{full_name:repo,id:7},sha:commit},base:{repo:{full_name:repo,id:7},ref:'main'}});p.event.repository={...repository,id:7};p.event.sender={login,id};p.actor=login;p.actorId=String(id);p.triggeringActor=login;return p;};
  for(const [login,id] of [['alice',10],['builder[bot]',20]]) {
    const p=context(login,id);
    assert.deepEqual(matrix(route(p,o))[0],['self-hosted','Linux','X64']);
    assert.equal(matrix(route(p,{...o,prPolicy:'all-hosted'}))[0],'ubuntu-latest');
    assert.throws(()=>route(p,{...o,linuxRunner:''}),/configured self-hosted/);
  }
  for(const mutate of [p=>p.event.pull_request.head.repo.id=8,p=>p.event.pull_request.head.repo.full_name='fork/project',p=>p.event.pull_request.base.ref='feature',p=>p.event.pull_request.user.id=99,p=>p.event.sender.id=99,p=>p.actorId='99',p=>p.triggeringActor='unknown',p=>p.actor='unknown']) {
    const p=context('alice',10);mutate(p);assert.equal(matrix(route(p,o))[0],'ubuntu-latest');
  }
  assert.equal(matrix(route(context('unknown',99),o))[0],'ubuntu-latest');
  assert.throws(()=>route(context('alice',10),{...o,trustedActors:'{"alice":"10"}'}),/Invalid trusted PR actor/);
});

test('trusted interactive smoke route requires dedicated label; external PR retains hosted smoke',()=>{
  const interactiveWindowsRunner='["self-hosted","Windows","X64","interactive"]';
  const o={interactiveWindowsRunner};
  assert.deepEqual(route(branch(),o).smokeRunner,['self-hosted','Windows','X64','interactive']);
  assert.deepEqual(matrix(route(branch(),o))[2],['self-hosted','Windows','X64','interactive']);
  assert.equal(route(pr(),o).smokeRunner,'windows-latest');
  assert.equal(route(branch()).smokeRunner,'windows-latest');
  assert.equal(route(branch(),{...o,hostedSmoke:false}).smokeRunner,null);
  assert.throws(()=>route(branch(),{interactiveWindowsRunner:'["self-hosted","Windows","X64"]'}),/interactive label/);
  assert.throws(()=>route(branch(),{interactiveWindowsRunner:'["windows-latest"]'}),/interactive label/);
  assert.deepEqual(route(tag(),{...o,allowReleaseRunners:true}).smokeRunner,['self-hosted','Windows','X64','interactive']);
});

test('verified control plane uses configured Linux runner only for trusted source',()=>{
  assert.deepEqual(route(branch()).controlRunner,['self-hosted','Linux','X64']);
  assert.equal(route(pr()).controlRunner,'ubuntu-latest');
  assert.equal(route(branch('feature')).controlRunner,'ubuntu-latest');
  assert.equal(route(branch(),{linuxRunner:''}).controlRunner,'ubuntu-latest');
  assert.deepEqual(route(tag(),{allowReleaseRunners:true}).controlRunner,['self-hosted','Linux','X64']);
});
