'use strict';
const fs=require('node:fs'),path=require('node:path');
const {assert,sha,trustedRouting,runner}=require('../ci-infrastructure/policy.cjs');
const {resolve,eventIdentity,trustedCandidateRunner,publishedManifestNoop,requireGates,version,safe,relative}=require('./identity.cjs');
const {build,accept,sign,extract,validateArtifact,assetNames,acceptanceEvidence,copyFailureDiagnostics}=require('./payload.cjs');
const {publish,client,signStates}=require('./publish.cjs');
const env=process.env;
const o=Object.fromEntries(Object.entries(env).filter(([k])=>k.startsWith('INPUT_')).map(([k,v])=>[k.slice(6).toLowerCase(),v]));
function out(k,v){
  const s=typeof v==='string'?v:JSON.stringify(v);assert(!/[\r\n]/.test(s),'Unsafe output');fs.appendFileSync(env.GITHUB_OUTPUT,k+'='+s+'\n');
}
function dir(){
  const p=fs.mkdtempSync(path.join(env.GITHUB_WORKSPACE,'shared-release-'));
  fs.appendFileSync(env.GITHUB_STATE,'payload_path='+p+'\n');return p;
}
function hosted(){assert(o.runner_environment==='github-hosted','Operation requires GitHub-hosted runner');}
function idFromInputs(){
  const id={commit:sha(o.resolved_commit),object:sha(o.resolved_object),version:version(o.resolved_version,o.version_policy),tag:o.resolved_tag,kind:o.resolved_kind,eligible:o.resolved_kind!=='candidate'};
  assert(['candidate','manifest','tag'].includes(id.kind)&&id.tag==='v'+id.version,'Invalid preflight identity');
  assert(!o.source_commit||o.source_commit===id.commit,'Source identity mismatch');
  assert(!o.release_version||o.release_version===id.version,'Version identity mismatch');
  assert(!o.release_tag||o.release_tag===id.tag,'Tag identity mismatch');
  return id;
}
function root(){
  const p=path.resolve(o.source_path),w=path.resolve(env.GITHUB_WORKSPACE);
  assert(path.dirname(p)===w&&/^shared-ci-[A-Za-z0-9]+$/.test(path.basename(p))&&fs.realpathSync(p)===p,'Expected verified detached checkout');return p;
}
function config(){
  for(const k of ['allow_manifest_release','allow_release_runners','allow_trusted_candidate_runners','allow_owned_draft_resume','candidate','skip_published_manifest','generate_release_notes'])assert(['true','false'].includes(o[k]),'Invalid boolean: '+k);
  assert(o.generate_release_notes!=='true'||!o.notes_path,'Generated notes cannot be combined with a notes file');
  if(o.artifact_name)assert(/^[A-Za-z0-9][A-Za-z0-9_-]{0,64}$/.test(o.artifact_name),'Unsafe artifact name');
  assert(['require-match','tag-authoritative'].includes(o.tag_manifest_policy),'Invalid tag manifest policy');
  if(o.version_manifest)o.manifest_path=o.version_manifest;
}
async function main(){
  config();
  const operation=o.operation;
  if(operation==='identify'||operation==='preflight'){
    if(o.runner_environment==='self-hosted'){
      assert(env.RUNNER_OS==='Linux' && (operation==='identify'||o.next_operation==='package'),'Only read-only identity or packaging preflight can use Linux control runner');
      assert(runner(o.control_plane_runner,'linux')!=='ubuntu-latest','Persistent control runner must be explicitly selected');
      const {identity}=eventIdentity(o.default_branch,o.trusted_pr_actors);
      assert(trustedRouting(identity,o.pr_runner_policy,o.allow_release_runners==='true'),'Untrusted source cannot use persistent control runner');
    }else hosted();
    if(operation==='preflight'){
      requireGates(o,['sign','publish'].includes(o.next_operation));
      sha(o.source_commit);
      if(o.candidate!=='true')assert(o.release_version&&o.release_tag,'Expected release version and tag required');
      if(['sign','publish'].includes(o.next_operation))validateArtifact(o.artifact_id,o.artifact_digest);
      if(o.next_operation==='publish')signStates(o);
      if(o.next_operation==='package'&&o.candidate!=='true')assert(o.acceptance_script,'Release package requires acceptance hook');
    }
    const id=resolve(o,{validator:operation==='identify',requireRelease:operation==='preflight'&&o.candidate!=='true',candidate:operation==='preflight'&&o.candidate==='true'});
    if(operation==='preflight'){
      const names=assetNames({...o,release_version:id.version},o.next_operation==='package');
      if(o.next_operation!=='package')assert(o.installer_name===names.installer,'Expected installer output mismatch');
      if(o.next_operation==='package'){
        acceptanceEvidence(o,names);
        if(o.acceptance_diagnostics_path){assert(o.acceptance_script,'Diagnostics require an acceptance hook');relative(o.acceptance_diagnostics_path);}
        assert(o.artifact_name&&o.package_script&&(o.installer_required==='false'||o.installer_output_dir),'Package inputs missing');
        relative(o.package_script);if(o.installer_required!=='false')relative(o.installer_output_dir);if(o.acceptance_script)relative(o.acceptance_script);
      }
    }
    const alreadyPublished=operation==='identify'&&await publishedManifestNoop(id,o.skip_published_manifest==='true',p=>client(env.GITHUB_REPOSITORY,o.token).list(p));
    if(alreadyPublished)console.log('Manifest version already published; no release or historical assets will be changed.');
    for(const [k,v] of Object.entries({commit:id.commit,source_object:id.object,version:id.version,tag:id.tag,release_eligible:id.eligible&&!alreadyPublished?'true':'false',already_published:alreadyPublished?'true':'false',kind:id.kind,windows_runner:JSON.stringify(id.runner)}))out(k,v);
    return;
  }
  const id=idFromInputs();
  const options={...o,release_version:id.version,release_tag:id.tag};
  if(operation==='build'){
    let trustedCandidate=false;
    if(o.runner_environment==='self-hosted'&&!id.eligible&&o.candidate==='true'&&o.allow_trusted_candidate_runners==='true'){
      const {identity}=eventIdentity(o.default_branch,o.trusted_pr_actors);
      trustedCandidate=trustedCandidateRunner(identity,true,true,o.pr_runner_policy)&&identity.expected===id.commit;
    }
    assert(o.runner_environment==='github-hosted'||(o.runner_environment==='self-hosted'&&((id.eligible&&o.allow_release_runners==='true')||trustedCandidate)),'Unapproved package runner');
    const target=dir(),installer=build(options,id,root(),target);
    out('artifact_directory',path.basename(target));out('installer_name',installer);return;
  }
  hosted();const target=dir();
  const raw=safe(env.GITHUB_WORKSPACE,'release-raw','dir');
  extract(raw,target,o.artifact_id,o.artifact_digest);
  if(operation==='accept'){
    const source=root();
    try{
      const installer=accept(options,id,source,target);
      out('artifact_directory',path.basename(target));out('installer_name',installer);return;
    }catch(error){
      if(o.acceptance_diagnostics_path){
        try{
          const dest=path.join(target,'failure-diagnostics');
          if(copyFailureDiagnostics(source,o.acceptance_diagnostics_path,dest))
            out('diagnostics_directory',path.relative(env.GITHUB_WORKSPACE,dest).split(path.sep).join('/'));
        }catch(diagnosticsError){console.error('Acceptance diagnostics rejected: '+String(diagnosticsError.message).replace(/[\r\n]/g,' '));}
      }
      throw error;
    }
  }
  assert(id.eligible,'Release-only stage');
  if(operation==='sign'){
    const installer=sign(options,id,target,o.signing_certificate,o.signing_password);
    out('artifact_directory',path.basename(target));out('installer_name',installer);return;
  }
  assert(operation==='publish','Unknown release operation');
  const fresh=()=>resolve(options,{requireRelease:true});
  const check=()=>{const v=fresh();assert(v.commit===id.commit&&v.object===id.object&&v.kind===id.kind,'Source changed before publication');};
  check();
  let notes='';
  if(o.notes_path){
    const p=safe(root(),o.notes_path);assert(fs.statSync(p).size<=60000,'Release notes too large');notes=fs.readFileSync(p,'utf8');
  }
  const url=await publish(options,id,target,notes,client(env.GITHUB_REPOSITORY,o.token),check);out('release_url',url);
}
main().catch(e=>{console.error('Release platform failed: '+String(e.message).replace(/[\r\n]/g,' '));process.exitCode=1;});
