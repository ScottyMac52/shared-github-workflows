'use strict';
const fs=require('node:fs'),path=require('node:path');
const {assert}=require('../ci-infrastructure/policy.cjs');
const {verifyArtifact}=require('../ci-infrastructure/artifacts.cjs');
const {safe}=require('../release-platform/identity.cjs');
function json(file,max=1024*1024){
  const st=fs.lstatSync(file);assert(st.isFile()&&!st.isSymbolicLink()&&st.size>0&&st.size<=max,'Missing or oversized JSON evidence');
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
function qualityProof(dir,commit,runId,attempt,required){
  const outer=verifyArtifact({dir,commit,runId,attempt,allowEarlier:true});
  const summary=json(safe(dir,'aggregate.json'));
  assert(Array.isArray(summary.errors)&&summary.errors.length===0&&Array.isArray(summary.stages),'Quality aggregate has failures or missing stages');
  const seen=new Set(),dirs=new Set();
  for(const row of summary.stages){
    assert(required.includes(row.stage)&&!seen.has(row.stage)&&row.passed===true,'Unexpected, duplicate or failed quality stage');
    assert(typeof row.report==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]*\/report\/index\.html$/.test(row.report),'Invalid quality stage report path');
    const name=row.report.split('/')[0];
    assert(name.endsWith('-'+row.stage+'-'+runId+'-'+outer.attempt)&&!dirs.has(name),'Quality stage identity mismatch');
    const child=safe(dir,name,'dir');
    verifyArtifact({dir:child,commit,runId,attempt:outer.attempt});
    safe(dir,row.report);
    const report=json(safe(child,'report/quality.json'),16*1024*1024);
    assert(report.stage===row.stage&&report.passed===true&&Array.isArray(report.errors)&&report.errors.length===0,'Quality stage failed or evidence invalid');
    seen.add(row.stage);dirs.add(name);
  }
  assert(seen.size===required.length&&required.every(s=>seen.has(s)),'Incomplete quality matrix');
  return {stages:[...seen],attempt:outer.attempt};
}
function resultIdentity(id,target,runId,attempt,qualityId){
  return {schema:1,commit:id.commit,object:id.object,version:id.version,tag:id.tag,target,runId,attempt,qualityArtifactId:qualityId};
}
function reportTarget(dir,id,target,runId,attempt,qualityId,runner,result){
  fs.writeFileSync(path.join(dir,'deployment.json'),JSON.stringify({...resultIdentity(id,target,runId,attempt,qualityId),runner,...result},null,2)+'\n',{flag:'wx'});
}
const successful=r=>r.passed===true&&['deployed','already-current'].includes(r.outcome)&&r.health==='passed'&&r.rollback==='not-needed'&&r.rollbackHealth==='not-needed';
function aggregate(dir,download,id,targets,o){
  const rows=[],errors=[],runId=process.env.GITHUB_RUN_ID,attempt=process.env.GITHUB_RUN_ATTEMPT;
  for(const target of targets){
    const name=o.artifact_prefix+'-target-'+target+'-'+runId+'-'+attempt;
    try{
      const child=safe(download,name,'dir');
      verifyArtifact({dir:child,commit:id.commit,runId,attempt});
      const result=json(safe(child,'deployment.json'));
      const expected=resultIdentity(id,target,runId,attempt,o.quality_artifact_id);
      assert(Object.entries(expected).every(([k,v])=>result[k]===v),'Target result identity mismatch');
      assert(typeof result.runner==='string'&&result.runner.length>0&&result.runner.length<=200,'Invalid runner report');
      assert(typeof result.passed==='boolean'&&typeof result.outcome==='string'&&typeof result.health==='string'&&typeof result.rollback==='string','Invalid target result');
      const passed=successful(result);
      rows.push({target,runner:result.runner,passed,outcome:result.outcome,health:result.health,rollback:result.rollback,rollbackHealth:result.rollbackHealth,report:name+'/deployment.json'});
      if(!passed)errors.push(target+': deployment or health gate failed');
      fs.mkdirSync(path.join(dir,name));
      fs.copyFileSync(safe(child,'deployment.json'),path.join(dir,name,'deployment.json'));
      fs.copyFileSync(safe(child,'shared-ci-manifest.json'),path.join(dir,name,'shared-ci-manifest.json'));
    }catch(e){
      rows.push({target,passed:false,outcome:'missing-or-invalid',health:'unknown',rollback:'unknown'});
      errors.push(target+': missing or invalid result evidence');
    }
  }
  // Matrix job result is a separate final gate; aggregate does not convert a failed job into success.
  const passed=errors.length===0;
  fs.writeFileSync(path.join(dir,'aggregate.json'),JSON.stringify({schema:1,commit:id.commit,object:id.object,version:id.version,tag:id.tag,runId,attempt,passed,targets:rows,errors},null,2)+'\n');
  const escape=s=>String(s??'').replace(/[<>&|\r\n]/g,' ');
  const md=['## Service deployment: '+escape(id.tag),'','| Target | Runner | Outcome | Health | Rollback | Result |','|---|---|---|---|---|---|',...rows.map(r=>'| '+[r.target,r.runner,r.outcome,r.health,r.rollback,r.passed?'PASS':'FAIL'].map(escape).join(' | ')+' |'),''];
  fs.writeFileSync(path.join(dir,'DeploymentSummary.md'),md.join('\n'));
  if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,md.join('\n')+'\n');
  return passed;
}
module.exports={json,qualityProof,reportTarget,aggregate,successful,resultIdentity};
