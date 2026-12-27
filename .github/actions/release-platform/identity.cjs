'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {assert,sha,identify,plan,gate}=require('../ci-infrastructure/policy.cjs');
const {verifySource}=require('../ci-infrastructure/source.cjs');
function version(value,policy){
  assert(typeof value==='string'&&value.length<=128,'Missing/oversized version');
  const n='(?:0|[1-9][0-9]*)';
  const numeric=new RegExp('^'+n+'\\.'+n+'\\.'+n+(policy==='numeric-4'?'\\.'+n:policy==='numeric-3-or-4'?'(?:\\.'+n+')?':'')+'$');
  const semver=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
  assert(['numeric-3','numeric-4','numeric-3-or-4','repo-semver'].includes(policy),'Invalid version policy');
  assert((policy==='repo-semver'?semver:numeric).test(value),'Version does not satisfy '+policy);
  return value;
}
function relative(s){
  assert(typeof s==='string'&&s.length<=240&&/^[A-Za-z0-9_][A-Za-z0-9_. -]*(?:\/[A-Za-z0-9_][A-Za-z0-9_. -]*)*$/.test(s)&&s.split('/').every(p=>!/[ .]$/.test(p)&&!/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)), 'Unsafe relative path');
  return s;
}
function safe(root,s,kind='file'){
  relative(s);let p=fs.realpathSync(root);
  for(const part of s.split('/')){p=path.join(p,part);const st=fs.lstatSync(p);assert(!st.isSymbolicLink(),'Linked paths forbidden');}
  const st=fs.lstatSync(p);assert(kind==='dir'?st.isDirectory():st.isFile(),'Missing '+kind+': '+s);
  assert(path.relative(fs.realpathSync(root),fs.realpathSync(p)).split(path.sep)[0]!=='..','Path escaped root');
  return p;
}
function run(program,args,cwd,env,message){
  const r=spawnSync(program,args,{cwd,env,stdio:'inherit',windowsHide:true,shell:false});
  assert(!r.error&&r.status===0,`${message}: ${r.error ? r.error.code || 'spawn error' : r.signal ? 'signal '+r.signal : 'exit '+r.status}`);
}
function childEnv(extra={}){
  const keys=['PATH','Path','PATHEXT','SystemRoot','SYSTEMROOT','WINDIR','ComSpec','COMSPEC','PROGRAMFILES','ProgramFiles','ProgramFiles(x86)','ProgramW6432','TEMP','TMP','TMPDIR','HOME','USERPROFILE','LOCALAPPDATA','APPDATA','CI','RUNNER_OS','RUNNER_ARCH','RUNNER_TEMP','RUNNER_TOOL_CACHE','DOTNET_ROOT','INNO_SETUP_ISCC','NUMBER_OF_PROCESSORS','LANG','LC_ALL'];
  return Object.assign(Object.fromEntries(keys.filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]])),extra);
}
function manifestVersion(root,s,policy){
  const file=safe(root,s);assert(fs.statSync(file).size<=1024*1024,'Version manifest too large');
  let v;
  if(s.endsWith('.json'))v=JSON.parse(fs.readFileSync(file,'utf8')).version;
  else if(s.endsWith('.toml')){
    const r=spawnSync(process.platform==='win32'?'python':'python3',['-I','-c','import sys,tomllib; print(tomllib.load(open(sys.argv[1],"rb"))["project"]["version"])',file],{encoding:'utf8',env:childEnv(),windowsHide:true,maxBuffer:16384});
    assert(!r.error&&r.status===0,'Invalid static pyproject version');v=r.stdout.trim();
  }else throw Error('Manifest must be JSON or PEP 621 TOML');
  return version(v,policy);
}
function hook(root,s,env,message){
  const file=safe(root,s),ext=path.extname(file).toLowerCase();
  if(ext==='.ps1')run('pwsh',['-NoLogo','-NoProfile','-NonInteractive',...(process.platform==='win32'?['-ExecutionPolicy','RemoteSigned']:[]),'-File',file],root,env,message);
  else if(['.js','.cjs','.mjs'].includes(ext))run(process.env.PROVIDER_NODE_EXECUTABLE||process.execPath,[file],root,env,message);
  else if(ext==='.py')run(process.platform==='win32'?'python':'python3',['-I',file],root,env,message);
  else throw Error('Unsupported reviewed hook type');
}
function selectReleaseVersion(identity, manifest, policy, tagManifestPolicy='require-match'){
  assert(['require-match','tag-authoritative'].includes(tagManifestPolicy),'Invalid tag manifest policy');
  assert(['numeric-3','numeric-4','numeric-3-or-4','repo-semver'].includes(policy),'Invalid version policy');
  const mv=manifest?version(manifest,policy):'';
  if(identity.kind!=='tag')return mv;
  const tagVersion=version(identity.ref.slice(11),policy);
  if(mv&&tagManifestPolicy==='require-match')assert(mv===tagVersion,'Tag and manifest version differ');
  return tagVersion;
}
function releaseDecision(i,v,manifest,allow){
  assert(typeof allow==='boolean','Invalid manifest release switch');
  if(i.kind==='tag')return {version:v,tag:'v'+v,eligible:true,kind:'tag'};
  const eligible=allow&&i.kind==='branch'&&i.trusted&&manifest&&i.eventName==='push';
  return {version:v,tag:v?'v'+v:'',eligible:Boolean(eligible),kind:eligible?'manifest':'candidate'};
}
function eventIdentity(defaultBranch,trustedPrActors='{}'){
  assert(process.env.GITHUB_SERVER_URL==='https://github.com','Unsupported GitHub server');
  const ctx={event:JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH,'utf8')),repository:process.env.GITHUB_REPOSITORY,eventName:process.env.GITHUB_EVENT_NAME,ref:process.env.GITHUB_REF,sha:process.env.GITHUB_SHA,actor:process.env.GITHUB_ACTOR,actorId:process.env.GITHUB_ACTOR_ID,triggeringActor:process.env.GITHUB_TRIGGERING_ACTOR};
  const identity={...identify(ctx,defaultBranch,trustedPrActors),eventName:ctx.eventName};
  return {ctx,identity};
}
function trustedCandidateRunner(i, candidate, enabled, prPolicy='all-hosted'){
  assert(typeof candidate==='boolean'&&typeof enabled==='boolean','Invalid candidate runner policy');
  return candidate&&enabled&&((i.kind==='branch'&&i.trusted===true&&i.ref==='refs/heads/'+i.defaultBranch&&['push','workflow_dispatch'].includes(i.eventName)) ||
    (i.kind==='pr'&&i.eventName==='pull_request'&&i.authorizedPr===true&&prPolicy==='authorized-same-repo'));
}
function packageRunner(identity,route,{candidate,allowCandidate,allowRelease,prPolicy='all-hosted'}){
  if(candidate){
    if(!trustedCandidateRunner(identity,candidate,allowCandidate,prPolicy))return 'windows-latest';
    assert(route!=='windows-latest','Trusted candidate requires a configured self-hosted Windows runner');
    return route;
  }
  return allowRelease?route:'windows-latest';
}
function context(o){
  const {ctx,identity}=eventIdentity(o.default_branch,o.trusted_pr_actors);
  assert(o.token,'GitHub token is required');
  const opts={identity,remote:'https://github.com/'+ctx.repository+'.git',token:o.token,server:'https://github.com',tempRoot:process.env.RUNNER_TEMP,workspace:process.env.GITHUB_WORKSPACE};
  return {ctx,identity,opts};
}
function resolve(o,{validator=false,keep=false,requireRelease=false,candidate=false}={}){
  const {identity,opts}=context(o);
  const source=verifySource(opts);
  if(o.source_commit)assert(sha(o.source_commit)===source.commit,'Expected source does not match verified ref');
  let checkout,ok=false;
  try{
    if(o.manifest_path||o.version_validation_script&&validator||keep)
      checkout=verifySource({...opts,checkout:true,expectedCommit:source.commit,expectedObject:source.object});
    const policy=o.version_policy;
    assert(['numeric-3','numeric-4','numeric-3-or-4','repo-semver'].includes(policy),'Invalid version policy');
    const mv=o.manifest_path?manifestVersion(checkout.path,o.manifest_path,policy):'';
    const v=selectReleaseVersion(identity,mv,policy,o.tag_manifest_policy);
    const result=releaseDecision(identity,v,!!o.manifest_path,o.allow_manifest_release==='true');
    if(requireRelease)assert(result.eligible&&!!v,'Publication requires new trusted version tag or explicit default-branch manifest release');
    if(candidate)assert(!result.eligible&&identity.kind!=='tag'&&!!v,'Candidate requires a non-release ref and manifest version');
    if(o.release_version)assert(o.release_version===v,'Release version mismatch');
    if(o.release_tag)assert(o.release_tag===result.tag,'Release tag mismatch');
    if(validator&&o.version_validation_script&&v)hook(checkout.path,o.version_validation_script,childEnv({RELEASE_VERSION:v,RELEASE_TAG:result.tag,CI_SOURCE_COMMIT:source.commit}),'Repository version validation failed');
    const route=plan(identity,source,{os:'windows',prPolicy:o.pr_runner_policy||'all-hosted',linuxRunner:o.linux_runner||'',windowsRunner:o.windows_runner||o.windows_runner_default||'',hostedSmoke:false,allowReleaseRunners:o.allow_release_runners==='true',timeout:Number(o.timeout_minutes||60),retention:Number(o.retention_days||0)});
    ok=true;
    return {...result,commit:source.commit,object:source.object,runner:packageRunner(identity,route.matrix.include[0].runner,{candidate,allowCandidate:o.allow_trusted_candidate_runners==='true',allowRelease:o.allow_release_runners==='true',prPolicy:o.pr_runner_policy}),path:keep?checkout.path:''};
  }finally{if(checkout&&(!keep||!ok))fs.rmSync(checkout.path,{recursive:true,force:true});}
}
// A previously published default-branch manifest version can be a successful
// no-op. Never apply this exception to a tag, candidate, or draft release.
// The caller's downstream jobs must still gate on release_eligible.
async function publishedManifestNoop(id, enabled, listReleases){
  assert(typeof enabled==='boolean','Invalid published manifest no-op switch');
  if(!enabled||!id.eligible||id.kind!=='manifest')return false;
  assert(typeof id.tag==='string'&&id.tag==='v'+id.version,'Invalid manifest release identity');
  const releases=await listReleases('/releases');
  assert(Array.isArray(releases)&&releases.every(r=>r&&typeof r.tag_name==='string'&&typeof r.draft==='boolean'),'Invalid release collection');
  const matching=releases.filter(r=>r.tag_name===id.tag);
  assert(matching.length<=1,'Multiple releases match manifest tag');
  return matching.length===1&&matching[0].draft===false;
}
function requireGates(o,packageGate=false){
  const results={quality:o.quality_result};if(packageGate)results.package=o.package_result;
  gate(Object.keys(results),results);
}
module.exports={version,relative,safe,childEnv,hook,selectReleaseVersion,releaseDecision,eventIdentity,trustedCandidateRunner,packageRunner,context,resolve,publishedManifestNoop,requireGates,run};
