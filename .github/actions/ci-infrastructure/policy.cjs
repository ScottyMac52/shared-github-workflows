'use strict';
const fail = message => { throw new Error(message); };
const assert = (condition, message) => { if (!condition) fail(message); };
const sha = value => {
  assert(typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value) && !/^0+$/.test(value), 'Invalid commit/object ID');
  return value;
};
function refPart(value) {
  assert(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) &&
    !value.includes('..') && !value.includes('//') && value.split('/').every(p => p && !p.startsWith('.') && !p.endsWith('.') && !p.endsWith('.lock')), 'Invalid ref name');
  return value;
}
const hosted = os => os === 'linux' ? 'ubuntu-latest' : 'windows-latest';
function runner(value, os) {
  assert(['linux','windows'].includes(os), 'Unsupported OS');
  if (!value) return hosted(os);
  let r;
  try { r = JSON.parse(value); } catch { fail('Runner must be JSON'); }
  const label = l => typeof l === 'string' && /^[A-Za-z0-9][A-Za-z0-9_. -]{0,79}$/.test(l) && l === l.trim();
  const labels = Array.isArray(r) ? r : typeof r === 'string' ? [r] : r && typeof r === 'object' ? (typeof r.labels === 'string' ? [r.labels] : r.labels) : null;
  assert(Array.isArray(labels) && labels.length && labels.every(label) && new Set(labels.map(l=>l.toLowerCase())).size === labels.length, 'Invalid runner labels');
  if (typeof r === 'string' || Array.isArray(r)) {
    if (labels.length === 1 && labels[0] === hosted(os)) return hosted(os);
    assert(labels.some(l=>l.toLowerCase()==='self-hosted'), 'Persistent runner requires self-hosted label');
  } else {
    assert(Object.keys(r).every(k=>['group','labels'].includes(k)) && label(r.group), 'Invalid runner group');
  }
  assert(labels.some(l=>l.toLowerCase()===os) && !labels.some(l=>l.toLowerCase()===(os==='linux'?'windows':'linux')), 'Runner OS label mismatch');
  assert(!labels.some(l=>/^(ubuntu|windows|macos)-/i.test(l)), 'Hosted/persistent labels cannot be mixed');
  return r;
}
function integer(value,min,max,label) {
  assert(Number.isInteger(value) && value>=min && value<=max, 'Invalid '+label);
  return value;
}
// Only GitHub-delivered event identities are considered. A login alone is not enough.
function authorizedPullRequest(ctx, defaultBranch, actorJson) {
  let actors;
  try { actors=JSON.parse(actorJson||'{}'); } catch { fail('Invalid trusted PR actor JSON'); }
  assert(actors && typeof actors==='object' && !Array.isArray(actors),'Trusted PR actors must be a login-to-ID object');
  const entries=Object.entries(actors);
  assert(entries.length<=32 && entries.every(([login,id])=>/^[a-z0-9][a-z0-9-]*(?:\[bot\])?$/.test(login) && Number.isSafeInteger(id) && id>0) && new Set(entries.map(([,id])=>id)).size===entries.length,'Invalid trusted PR actor entries');
  const known=(login,id)=>typeof login==='string' && Object.hasOwn(actors,login.toLowerCase()) && actors[login.toLowerCase()]===id;
  const e=ctx.event, pr=e.pull_request;
  return Number.isSafeInteger(e.repository.id) && pr.head?.repo?.id===e.repository.id && pr.base?.repo?.id===e.repository.id &&
    pr.head.repo.full_name?.toLowerCase()===ctx.repository.toLowerCase() && pr.base.ref===defaultBranch &&
    known(pr.user?.login,pr.user?.id) && known(e.sender?.login,e.sender?.id) &&
    known(ctx.actor,Number(ctx.actorId)) && typeof ctx.triggeringActor==='string' && Object.hasOwn(actors,ctx.triggeringActor.toLowerCase());
}
function identify(ctx, defaultBranch, trustedPrActors='{}') {
  refPart(defaultBranch);
  const e=ctx.event, repository=ctx.repository;
  assert(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository), 'Invalid repository');
  assert(e.repository?.full_name?.toLowerCase()===repository.toLowerCase() && e.repository.default_branch===defaultBranch, 'Repository/default branch mismatch');
  assert(typeof e.repository.private==='boolean', 'Missing repository visibility');
  const expected=sha(ctx.sha);
  const bot = [ctx.actor,ctx.triggeringActor,e.sender?.login,e.pull_request?.user?.login].some(a=>/\[bot\]$|^dependabot$/i.test(a||'')) || [e.sender?.type,e.pull_request?.user?.type].includes('Bot');
  assert(ctx.actor && ctx.triggeringActor, 'Missing actor context');
  let kind, trusted=false, authorizedPr=false;
  if (ctx.eventName==='pull_request') {
    const pr=e.pull_request;
    assert(Number.isSafeInteger(e.number) && e.number>0 && pr?.base?.repo?.full_name?.toLowerCase()===repository.toLowerCase(), 'Invalid PR context');
    assert(ctx.ref===`refs/pull/${e.number}/merge` || ctx.ref===`refs/pull/${e.number}/head`, 'Invalid advertised PR ref');
    if(ctx.ref.endsWith('/head')) assert(sha(pr.head.sha)===expected,'PR head mismatch');
    kind='pr';
    // Default and legacy private opt-in are unchanged. Explicit allowlist is separate.
    authorizedPr=authorizedPullRequest(ctx,defaultBranch,trustedPrActors);
    trusted=!bot && e.repository.private && pr.head?.repo?.full_name?.toLowerCase()===repository.toLowerCase() &&
      pr.base.ref===defaultBranch && ['OWNER','MEMBER','COLLABORATOR'].includes(pr.author_association);
  } else if (ctx.eventName==='push' && ctx.ref.startsWith('refs/tags/')) {
    refPart(ctx.ref.slice(10));
    assert(/^v\d+\.\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?$/.test(ctx.ref.slice(10)), 'Not a version tag');
    assert(e.ref===ctx.ref && e.created===true && e.deleted===false && e.forced===false && /^0+$/.test(e.before||'') && e.before.length===expected.length && !bot, 'Not a trusted new tag push');
    sha(e.after);
    kind='tag';
  } else if (['push','workflow_dispatch'].includes(ctx.eventName) && ctx.ref.startsWith('refs/heads/')) {
    refPart(ctx.ref.slice(11));
    if(ctx.eventName==='push') assert(e.ref===ctx.ref && e.deleted===false && sha(e.after)===expected, 'Invalid branch push');
    kind='branch';
    trusted=!bot && ctx.ref===`refs/heads/${defaultBranch}` && !(ctx.eventName==='push' && e.forced!==false);
  } else fail('Unsupported event/ref combination');
  return {kind,expected,ref:ctx.ref,defaultBranch,trusted,authorizedPr,tagObject:kind==='tag'?e.after:''};
}
function trustedRouting(identity, prPolicy, allowReleaseRunners) {
  assert(['all-hosted','untrusted-hosted','authorized-same-repo'].includes(prPolicy),'Invalid PR policy');
  return identity.kind==='tag' ? allowReleaseRunners===true : identity.kind==='pr' ? (prPolicy==='authorized-same-repo' ? identity.authorizedPr===true : prPolicy==='untrusted-hosted' && identity.trusted===true) : identity.trusted===true;
}
function plan(identity, verified, options) {
  assert((verified.commit===identity.expected || (identity.kind==='tag' && verified.object===identity.expected)) && verified.ref===identity.ref, 'Unverified source identity');
  assert(['all-hosted','untrusted-hosted','authorized-same-repo'].includes(options.prPolicy), 'Invalid PR policy');
  assert(['linux','windows','both'].includes(options.os), 'Invalid OS matrix');
  assert(typeof options.hostedSmoke==='boolean' && typeof options.allowReleaseRunners==='boolean', 'Invalid stage policy');
  const timeout=integer(options.timeout,1,360,'timeout');
  const retention=integer(options.retention,0,90,'retention');
  const linux=runner(options.linuxRunner,'linux'), windows=runner(options.windowsRunner,'windows');
  const tag=identity.kind==='tag';
  assert(!tag || verified.onDefault===true, 'Tag commit is not on default branch');
  const trusted=trustedRouting(identity,options.prPolicy,options.allowReleaseRunners);
  const selected = options.os==='both'?['linux','windows']:[options.os];
  if(identity.kind==='pr' && options.prPolicy==='authorized-same-repo' && trusted)
    for(const os of selected) assert((os==='linux'?linux:windows)!==hosted(os),'Authorized PR requires a configured self-hosted '+os+' runner');
  const include=selected.map(os=>({stage:os,os,runner:trusted?(os==='linux'?linux:windows):hosted(os),shell:os==='linux'?'bash':'pwsh'}));
  // Explicit desktop opt-in: trusted sources use a dedicated interactive runner.
  // Untrusted PRs and legacy callers retain the hosted smoke route.
  let smokeRunner=null;
  if(options.hostedSmoke){
    smokeRunner=hosted('windows');
    if(options.interactiveWindowsRunner){
      const r=runner(options.interactiveWindowsRunner,'windows');
      const labels=Array.isArray(r)?r:r&&typeof r==='object'?(Array.isArray(r.labels)?r.labels:[r.labels]):[r];
      assert(r!==hosted('windows') && labels.some(l=>l.toLowerCase()==='interactive') && labels.some(l=>l.toLowerCase()==='self-hosted'),'Interactive smoke requires a self-hosted Windows runner with the interactive label');
      if(trusted) smokeRunner=r;
    }
    include.push({stage:'windows-smoke',os:'windows',runner:smokeRunner,shell:'pwsh'});
  }
  return {matrix:{include},requiredStages:include.map(x=>x.stage),timeout,retention,
    concurrency:'v1-ci-'+identity.ref, cancelInProgress:!tag, commit:verified.commit,
    // Candidate identity only: no release permission until Phase 2 validates the version and authorization.
    tagCandidate:tag, trustedRunner:trusted, smokeRunner, controlRunner:trusted?linux:hosted('linux')};
}
function gate(required, results) {
  assert(Array.isArray(required) && required.length && required.every(s=>typeof s==='string' && /^[a-z][a-z0-9-]*$/.test(s)) && new Set(required).size===required.length,'Invalid required stages');
  assert(results && typeof results==='object' && !Array.isArray(results),'Missing stage results');
  for(const name of required) assert(Object.hasOwn(results,name) && (results[name]==='success'||results[name]?.result==='success'), 'Required stage did not succeed: '+name);
  return true;
}
module.exports={assert,sha,refPart,runner,integer,identify,plan,gate,hosted,trustedRouting};


