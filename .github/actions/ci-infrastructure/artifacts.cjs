'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {assert,integer,sha}=require('./policy.cjs');
function artifact({root,relative,name,runId,attempt,retention,commit}){
  assert(typeof relative==='string' && /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(relative) &&
    relative.split('/').every(x=>x!=='.'&&x!=='..'&&!x.endsWith('.')), 'Unsafe artifact path');
  assert(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(name),'Invalid artifact name');
  assert(/^\d+$/.test(runId)&&/^\d+$/.test(attempt),'Invalid run identity');
  integer(retention,0,90,'retention'); sha(commit);
  let dir=fs.realpathSync(root);
  for(const part of relative.split('/')){
    dir=path.join(dir,part);
    const st=fs.lstatSync(dir);
    assert(st.isDirectory()&&!st.isSymbolicLink(),'Artifact directory must not use links');
  }
  const files=inventory(dir,false);
  const manifest={schema:1,commit,runId,attempt,files};
  fs.writeFileSync(path.join(dir,'shared-ci-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  return {path:dir,name:name+'-'+runId+'-'+attempt,retention,manifest};
}
function inventory(dir,skipManifest){
  const files=[];
  // Manifest covers all actual files; hidden files and links are forbidden to match upload semantics.
  function walk(base){
    for(const entry of fs.readdirSync(base,{withFileTypes:true})){
      assert(/^[A-Za-z0-9_][A-Za-z0-9_. -]*$/.test(entry.name)&&!entry.name.endsWith('.')&&!entry.name.endsWith(' '),'Unsafe artifact entry');
      const file=path.join(base,entry.name);
      assert(!entry.isSymbolicLink(),'Artifact links are forbidden');
      if(entry.isDirectory()) walk(file);
      else{
        assert(entry.isFile(),'Unsupported artifact entry');
        const rel=path.relative(dir,file).split(path.sep).join('/');
        if(rel==='shared-ci-manifest.json'&&skipManifest)continue;
        assert(rel!=='shared-ci-manifest.json','Reserved manifest filename');
        const fd=fs.openSync(file,'r');
        let size=0; const hash=crypto.createHash('sha256'),buffer=Buffer.alloc(1024*1024);
        try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0){size+=n;hash.update(buffer.subarray(0,n));}}finally{fs.closeSync(fd);}
        files.push({path:rel,size,sha256:hash.digest('hex')});
      }
    }
  }
  walk(dir); assert(files.length>0,'Artifact has no files');
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  assert(new Set(files.map(f=>f.path.toLowerCase())).size===files.length,'Case-colliding artifact paths');
  return files;
}
function verifyArtifact({dir,commit,runId,attempt,allowEarlier=false}){
  sha(commit);assert(/^[1-9]\d*$/.test(runId)&&/^[1-9]\d*$/.test(attempt),'Invalid expected run identity');
  const st=fs.lstatSync(dir);assert(st.isDirectory()&&!st.isSymbolicLink(),'Unsafe artifact root');
  const p=path.join(dir,'shared-ci-manifest.json'),ms=fs.lstatSync(p);
  assert(ms.isFile()&&!ms.isSymbolicLink()&&ms.size<=16*1024*1024,'Invalid artifact manifest');
  const m=JSON.parse(fs.readFileSync(p,'utf8'));
  assert(m.schema===1&&m.commit===commit&&m.runId===runId&&typeof m.attempt==='string'&&/^[1-9]\d*$/.test(m.attempt)&&
    (allowEarlier?BigInt(m.attempt)<=BigInt(attempt):m.attempt===attempt),'Artifact provenance mismatch');
  assert(JSON.stringify(inventory(dir,true))===JSON.stringify(m.files),'Artifact inventory/digest mismatch');
  return m;
}
module.exports={artifact,verifyArtifact};
