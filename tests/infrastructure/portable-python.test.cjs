'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {version,official,checkPackage}=require('../../.github/actions/portable-python/index.cjs');
test('only an exact approved Python patch is accepted',()=>{
  assert.equal(version('3.12.10'),'3.12.10');
  for(const v of ['3.12','3.12.x','3.12.10;whoami','2.7.18','3.12.01'])assert.throws(()=>version(v));
});
test('NuGet URL is HTTPS official host and expected path',()=>{
  assert.equal(official('https://api.nuget.org/v3/catalog0/test.json','/v3/catalog0/'),'https://api.nuget.org/v3/catalog0/test.json');
  for(const u of ['http://api.nuget.org/v3/catalog0/a','https://evil.example/v3/catalog0/a','https://api.nuget.org/other','https://api.nuget.org:444/v3/catalog0/a'])assert.throws(()=>official(u,'/v3/catalog0/'));
});
test('official catalog identity and SHA512 digest fail closed',()=>{
  const bytes=Buffer.from('test fixture, not an interpreter'),meta={id:'python',version:'3.12.10',packageHashAlgorithm:'SHA512',packageHash:crypto.createHash('sha512').update(bytes).digest('base64')};
  assert.doesNotThrow(()=>checkPackage(meta,bytes,'3.12.10'));
  assert.throws(()=>checkPackage(meta,Buffer.from('tampered'),'3.12.10'));
  for(const patch of [{id:'other'},{version:'3.12.9'},{packageHashAlgorithm:'SHA256'},{packageHash:'bad'}]) assert.throws(()=>checkPackage({...meta,...patch},bytes,'3.12.10'));
});
