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
function identify(ctx, defaultBranch) {
  refPart(defaultBranch);
  const e=ctx.event, repository=ctx.repository;
  assert(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository), 'Invalid repository');
  assert(e.repository?.full_name?.toLowerCase()===repository.toLowerCase() && e.repository.default_branch===defaultBranch, 'Repository/default branch mismatch');
  assert(typeof e.repository.private==='boolean', 'Missing repository visibility');
  const expected=sha(ctx.sha);
  const bot = [ctx.actor,ctx.triggeringActor,e.sender?.login,e.pull_request?.user?.login].some(a=>/\[bot\]$|^dependabot$/i.test(a||'')) || [e.sender?.type,e.pull_request?.user?.type].includes('Bot');
  assert(ctx.actor && ctx.triggeringActor, 'Missing actor context');
  let kind, trusted=false;
  if (ctx.eventName==='pull_request') {
    const pr=e.pull_request;
    assert(Number.isSafeInteger(e.number) && e.number>0 && pr?.base?.repo?.full_name?.toLowerCase()===repository.toLowerCase(), 'Invalid PR context');
    assert(ctx.ref===`refs/pull/${e.number}/merge` || ctx.ref===`refs/pull/${e.number}/head`, 'Invalid advertised PR ref');
    if(ctx.ref.endsWith('/head')) assert(sha(pr.head.sha)===expected,'PR head mismatch');
    kind='pr';
    // PRs are hosted by default, even same-repository PRs. Private opt-in only.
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
  return {kind,expected,ref:ctx.ref,defaultBranch,trusted,tagObject:kind==='tag'?e.after:''};
}
function plan(identity, verified, options) {
  assert((verified.commit===identity.expected || (identity.kind==='tag' && verified.object===identity.expected)) && verified.ref===identity.ref, 'Unverified source identity');
  assert(['all-hosted','untrusted-hosted'].includes(options.prPolicy), 'Invalid PR policy');
  assert(['linux','windows','both'].includes(options.os), 'Invalid OS matrix');
  assert(typeof options.hostedSmoke==='boolean' && typeof options.allowReleaseRunners==='boolean', 'Invalid stage policy');
  const timeout=integer(options.timeout,1,360,'timeout');
  const retention=integer(options.retention,0,90,'retention');
  const linux=runner(options.linuxRunner,'linux'), windows=runner(options.windowsRunner,'windows');
  const tag=identity.kind==='tag';
  assert(!tag || verified.onDefault===true, 'Tag commit is not on default branch');
  const trusted= tag ? options.allowReleaseRunners : identity.trusted && (identity.kind!=='pr'||options.prPolicy==='untrusted-hosted');
  const selected = options.os==='both'?['linux','windows']:[options.os];
  const include=selected.map(os=>({stage:os,os,runner:trusted?(os==='linux'?linux:windows):hosted(os),shell:os==='linux'?'bash':'pwsh'}));
  if(options.hostedSmoke) include.push({stage:'windows-smoke',os:'windows',runner:hosted('windows'),shell:'pwsh'});
  return {matrix:{include},requiredStages:include.map(x=>x.stage),timeout,retention,
    concurrency:'v1-ci-'+identity.ref, cancelInProgress:!tag, commit:verified.commit,
    // Candidate identity only: no release permission until Phase 2 validates the version and authorization.
    tagCandidate:tag, trustedRunner:trusted};
}
function gate(required, results) {
  assert(Array.isArray(required) && required.length && required.every(s=>typeof s==='string' && /^[a-z][a-z0-9-]*$/.test(s)) && new Set(required).size===required.length,'Invalid required stages');
  assert(results && typeof results==='object' && !Array.isArray(results),'Missing stage results');
  for(const name of required) assert(Object.hasOwn(results,name) && (results[name]==='success'||results[name]?.result==='success'), 'Required stage did not succeed: '+name);
  return true;
}
module.exports={assert,sha,refPart,runner,integer,identify,plan,gate,hosted};


