'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {publishedManifestNoop}=require('../../.github/actions/release-platform/identity.cjs');
const identity={kind:'manifest',eligible:true,version:'1.6.0.0',tag:'v1.6.0.0'};
const published={tag_name:identity.tag,draft:false};
const draft={tag_name:identity.tag,draft:true};
const list=records=>async path=>{assert.equal(path,'/releases');return records;};
const forbidden=async()=>{assert.fail('Unexpected release API call');};

test('manifest no-op is opt-in and limited to eligible manifest releases',async()=>{
  assert.equal(await publishedManifestNoop(identity,false,forbidden),false);
  assert.equal(await publishedManifestNoop({...identity,kind:'tag'},true,forbidden),false);
  assert.equal(await publishedManifestNoop({...identity,kind:'candidate',eligible:false},true,forbidden),false);
  assert.equal(await publishedManifestNoop({...identity,eligible:false},true,forbidden),false);
});
test('exact public version can be skipped without performing a mutation',async()=>{
  assert.equal(await publishedManifestNoop(identity,true,list([{tag_name:'v1.5.0.0',draft:false},published])),true);
  assert.equal(await publishedManifestNoop(identity,true,list([{tag_name:'v1.6.0.1',draft:false}])),false);
  assert.equal(await publishedManifestNoop(identity,true,list([])),false);
});
test('drafts are not mistaken for published releases and still require normal recovery checks',async()=>{
  assert.equal(await publishedManifestNoop(identity,true,list([draft])),false);
  await assert.rejects(publishedManifestNoop(identity,true,list([published,draft])),/Multiple releases/);
});
test('malformed response and API failures never turn into a no-op',async()=>{
  await assert.rejects(publishedManifestNoop(identity,true,list([{tag_name:identity.tag}])),/Invalid release collection/);
  await assert.rejects(publishedManifestNoop(identity,true,list(null)),/Invalid release collection/);
  await assert.rejects(publishedManifestNoop(identity,true,async()=>{throw Error('API denied');}),/API denied/);
  await assert.rejects(publishedManifestNoop({...identity,tag:'v1.5.0.0'},true,forbidden),/Invalid manifest release identity/);
});
