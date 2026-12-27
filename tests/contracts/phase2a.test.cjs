'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),YAML=require('yaml');
const root=path.resolve(__dirname,'../..');
const load=p=>{const d=YAML.parseDocument(fs.readFileSync(path.join(root,p),'utf8'),{version:'1.2',uniqueKeys:true});assert.equal(d.errors.length,0,d.errors.map(e=>e.message).join('\n'));return d.toJS();};
const e=s=>'$'+'{{ '+s+' }}';
test('Phase 2A exposes exactly the typed release contracts',()=>{
  const c=JSON.parse(fs.readFileSync(path.join(root,'contracts/v1.json'),'utf8'));
  for(const n of ['v1-release-identity.yml','v1-package-windows.yml','v1-package-candidate.yml','v1-sign-artifacts.yml','v1-publish-artifacts.yml']){
    const spec=c.workflows[n],w=load('.github/workflows/'+n),defs=Object.assign({},...spec.sets.map(s=>c.inputSets[s]),spec.inputs),actual=w.on.workflow_call.inputs;
    assert.deepEqual(Object.keys(actual).sort(),Object.keys(defs).sort(),n);
    for(const [k,v] of Object.entries(defs)){assert.equal(actual[k].type,v.type,k);assert.equal(actual[k].required,v.required,k);if(Object.hasOwn(v,'default'))assert.equal(actual[k].default,v.default,k);}
    assert.deepEqual(Object.keys(w.on),['workflow_call']);assert.deepEqual(w.permissions,{contents:'read'});
    assert.deepEqual(Object.keys(w.on.workflow_call.outputs),spec.outputs);
    assert.deepEqual(Object.keys(w.on.workflow_call.secrets||{}).sort(),Object.keys(spec.secrets||{}).sort());
  }
});
test('candidate and release share one packaging core; acceptance is hosted and exact artifact-bound',()=>{
  for(const [n,v] of [['v1-package-windows.yml',false],['v1-package-candidate.yml',true]]){
    const w=load('.github/workflows/'+n);assert.equal(w.jobs.package.uses,'./.github/workflows/v1-package-core.yml');assert.equal(w.jobs.package.with.candidate,v);
  }
  const w=load('.github/workflows/v1-package-core.yml'),b=w.jobs.build,a=w.jobs.accept;
  assert.deepEqual(b.needs,['preflight']);assert.equal(b['runs-on'],e('fromJSON(needs.preflight.outputs.windows_runner)'));
  assert.deepEqual(a.needs,['preflight','build']);assert.equal(a['runs-on'],'windows-latest');
  assert.equal(b.steps[0].with.source_object,e('needs.preflight.outputs.source_object'));
  const download=a.steps.find(s=>s.with?.['artifact-ids']);assert.equal(download.with['artifact-ids'],e('needs.build.outputs.artifact_id'));assert.equal(download.with['skip-decompress'],true);assert.equal(download.with['digest-mismatch'],'error');
  assert.equal(a.steps.find(s=>s.id==='accept').with.artifact_digest,e('needs.build.outputs.artifact_digest'));
  assert.equal(w.on.workflow_call.outputs.artifact_id.value,e('jobs.accept.outputs.artifact_id'));
});
test('only publisher receives contents write; signing isolated and publication serialized',()=>{
  const s=load('.github/workflows/v1-sign-artifacts.yml'),p=load('.github/workflows/v1-publish-artifacts.yml');
  assert.equal(s.jobs.sign['runs-on'],'windows-latest');assert.deepEqual(s.jobs.sign.permissions,{contents:'read'});assert.equal(s.jobs.sign.steps.find(x=>x.id==='sign').with.signing_certificate,e('secrets.signing_certificate'));
  assert.deepEqual(p.jobs.preflight.permissions,{contents:'read'});assert.deepEqual(p.jobs.publish.permissions,{contents:'write'});assert.equal(p.jobs.publish['runs-on'],'ubuntu-latest');assert.equal(p.concurrency['cancel-in-progress'],false);
  assert.ok(!p.jobs.publish.steps.some(x=>x.run));assert.equal(p.jobs.publish.steps.find(x=>x.id==='publish').with.artifact_digest,e('inputs.artifact_digest'));
});
test('manual validation cannot publish or sign or use persistent runners',()=>{
  const w=load('.github/workflows/validate-v1-release.yml');
  assert.deepEqual(Object.keys(w.on),['workflow_dispatch']);assert.deepEqual(w.permissions,{contents:'read'});
  assert.equal(w.jobs.identity.with.allow_manifest_release,false);assert.equal(w.jobs.candidate.with.allow_release_runners,false);
  assert.deepEqual(w.jobs.quality.strategy.matrix.os,['ubuntu-latest','windows-latest']);assert.deepEqual(Object.keys(w.jobs).sort(),['candidate','identity','quality','verify-candidate']);
});

test('published manifest no-op is default-off and exposed only in hosted read-only identity',()=>{
  const w=load('.github/workflows/v1-release-identity.yml');
  assert.equal(w.on.workflow_call.inputs.skip_published_manifest.default,false);
  assert.equal(w.jobs.identity['runs-on'],e('fromJSON(inputs.control_plane_runner)'));
  assert.deepEqual(w.permissions,{contents:'read'});
  assert.equal(w.jobs.identity.steps.find(s=>s.id==='identity').with.skip_published_manifest,e('inputs.skip_published_manifest'));
  assert.equal(w.jobs.identity.outputs.already_published,e('steps.identity.outputs.already_published'));
  assert.equal(w.on.workflow_call.outputs.already_published.value,e('jobs.identity.outputs.already_published'));
});

test('generated release notes are opt-in and wired through preflight and publisher',()=>{
  const w=load('.github/workflows/v1-publish-artifacts.yml');
  assert.equal(w.on.workflow_call.inputs.generate_release_notes.default,false);
  for(const [job,id] of [['preflight','verify'],['publish','publish']]){
    const step=w.jobs[job].steps.find(s=>s.id===id);
    assert.equal(step.with.generate_release_notes,e('inputs.generate_release_notes'));
    assert.equal(step.with.notes_path,e('inputs.notes_path'));
  }
  assert.deepEqual(w.jobs.preflight.permissions,{contents:'read'});
  assert.deepEqual(w.jobs.publish.permissions,{contents:'write'});
});

test('tag manifest policy is default-strict and wired to every release stage',()=>{
  const expected=e('inputs.tag_manifest_policy');
  for(const n of ['v1-release-identity.yml','v1-package-windows.yml','v1-package-core.yml','v1-sign-artifacts.yml','v1-publish-artifacts.yml']){
    const w=load('.github/workflows/'+n);
    assert.equal(w.on.workflow_call.inputs.tag_manifest_policy.default,'require-match',n);
    if(n==='v1-package-windows.yml')assert.equal(w.jobs.package.with.tag_manifest_policy,expected);
    else for(const job of Object.values(w.jobs)){
      for(const step of job.steps||[])if(step.uses?.includes('/release-platform@')){
        assert.equal(step.with.tag_manifest_policy,expected,n);
      }
    }
  }
  const c=load('.github/workflows/v1-package-candidate.yml');
  assert.equal(c.jobs.package.with.candidate,true);
  assert.ok(!c.jobs.package.with.tag_manifest_policy);
});

test('post-acceptance evidence is explicit, default-off and verified in the hosted candidate fixture',()=>{
  for(const n of ['v1-package-windows.yml','v1-package-candidate.yml','v1-package-core.yml']){
    const w=load('.github/workflows/'+n);
    assert.equal(w.on.workflow_call.inputs.acceptance_evidence_path.default,'');
    if(n!=='v1-package-core.yml')assert.equal(w.jobs.package.with.acceptance_evidence_path,e('inputs.acceptance_evidence_path'));
    else for(const job of Object.values(w.jobs)){
      for(const step of job.steps||[])if(step.uses?.includes('/release-platform@'))assert.equal(step.with.acceptance_evidence_path,e('inputs.acceptance_evidence_path'));
    }
  }
  const w=load('.github/workflows/validate-v1-release.yml');
  assert.equal(w.jobs.candidate.with.acceptance_evidence_path,'dist/TEST-EVIDENCE.json');
  assert.equal(w.jobs['verify-candidate'].needs,'candidate');
  assert.equal(w.jobs['verify-candidate'].steps[0].with['artifact-ids'],e('needs.candidate.outputs.artifact_id'));
  assert.equal(w.jobs['verify-candidate'].steps[0].with['digest-mismatch'],'error');
});


test('packaging provisions an explicit optional SDK on the build runner only',()=>{
  for(const n of ['v1-package-windows.yml','v1-package-candidate.yml','v1-package-core.yml']){
    const w=load('.github/workflows/'+n);
    assert.equal(w.on.workflow_call.inputs.dotnet_version.default,'');
    if(n!=='v1-package-core.yml')assert.equal(w.jobs.package.with.dotnet_version,e('inputs.dotnet_version'));
    else {
      const step=w.jobs.build.steps.find(s=>s.uses?.startsWith('actions/setup-dotnet@'));
      assert.equal(step.with['dotnet-version'],e('inputs.dotnet_version'));
      assert.equal(step.if,e("inputs.package_profile == 'dotnet-inno' && inputs.dotnet_version != ''"));
      assert.equal(step.env.DOTNET_INSTALL_DIR,e('runner.temp')+'/dotnet');
      assert.ok(w.jobs.build.steps.indexOf(step)<w.jobs.build.steps.findIndex(s=>s.id==='build'));
      assert.ok(!w.jobs.accept.steps.some(s=>s.uses?.startsWith('actions/setup-dotnet@')));
    }
  }
  const v=load('.github/workflows/validate-v1-release.yml');
  assert.equal(v.jobs.candidate.with.dotnet_version,'10.0.x');
});


test('candidate build runner opt-in is explicit and never moves hosted acceptance',()=>{
  const c=load('.github/workflows/v1-package-candidate.yml'),core=load('.github/workflows/v1-package-core.yml');
  assert.equal(c.on.workflow_call.inputs.allow_trusted_candidate_runners.default,false);
  assert.equal(core.on.workflow_call.inputs.allow_trusted_candidate_runners.default,false);
  assert.equal(c.jobs.package.with.allow_trusted_candidate_runners,e('inputs.allow_trusted_candidate_runners'));
  for(const [job,id] of [['preflight','verify'],['build','build'],['accept','accept']]){
    assert.equal(core.jobs[job].steps.find(s=>s.id===id).with.allow_trusted_candidate_runners,e('inputs.allow_trusted_candidate_runners'));
  }
  assert.equal(core.jobs.accept['runs-on'],'windows-latest');
  assert.equal(core.jobs.build['runs-on'],e('fromJSON(needs.preflight.outputs.windows_runner)'));
  const w=load('.github/workflows/validate-v1-release.yml');
  assert.equal(w.jobs.candidate.with.allow_trusted_candidate_runners,false);
  const release=load('.github/workflows/v1-package-windows.yml');
  assert.ok(!release.on.workflow_call.inputs.allow_trusted_candidate_runners);
});


test('failure diagnostics are opt-in and isolated from the accepted release payload',()=>{
  for(const n of ['v1-package-candidate.yml','v1-package-windows.yml','v1-package-core.yml']){
    const w=load('.github/workflows/'+n);
    for(const k of ['acceptance_diagnostics_path','acceptance_diagnostics_name'])assert.equal(w.on.workflow_call.inputs[k].default,'');
    if(n!=='v1-package-core.yml')assert.equal(w.jobs.package.with.acceptance_diagnostics_path,e('inputs.acceptance_diagnostics_path'));
    else{
      const step=w.jobs.accept.steps.find(s=>s.name==='Upload hosted acceptance failure diagnostics');
      assert.equal(step.if,e("failure() && steps.accept.outputs.diagnostics_directory != ''"));
      assert.equal(step.with.path,e('steps.accept.outputs.diagnostics_directory'));
      assert.ok(w.jobs.accept.steps.indexOf(step)<w.jobs.accept.steps.findIndex(s=>s.id==='upload'));
    }
  }
});
