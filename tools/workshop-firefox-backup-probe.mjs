const reply=async(stage,info='')=>fetch(RECEIPT,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({stage,info})});
const wait=async(predicate,label)=>{
  for(let i=0;i<200;i++){
    if(await predicate())return;
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw Error(label);
};
const digest=async bytes=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))]
  .map(byte=>byte.toString(16).padStart(2,'0')).join('');
async function dropFixtureSource(id){
  const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open('mediaforge-workshop-inactive-v1',1);
    request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
  });
  try{
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('originals','readwrite');
      tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);
      tx.objectStore('originals').delete(id);
    });
  }finally{db.close();}
}
try{
  const file=document.getElementById('backup-file');
  const count=document.getElementById('backup-expected-count');
  const result=document.getElementById('backup-status');
  const countState=document.getElementById('backup-count-status');
  const restore=document.getElementById('backup-restore');
  document.getElementById('local-library').open=true;
  document.getElementById('inactive-backup').open=true;
  const library=await import('./src/workshop/local-library.mjs');
  for(const fixture of FIXTURES){
    const setExpected=value=>{
      count.value=String(value);
      count.dispatchEvent(new Event('input'));
    };
    setExpected(fixture.hashes.length===120?119:fixture.hashes.length+1);
    const raw=await (await fetch(browser.runtime.getURL(fixture.file))).arrayBuffer();
    function chooseArchive(){
      const transfer=new DataTransfer();
      transfer.items.add(new File([raw],'synthetic-manager-export.zip',{type:'application/zip'}));
      file.files=transfer.files;
      file.dispatchEvent(new Event('change'));
    }
    chooseArchive();
    await wait(()=>countState.textContent.includes('Nothing was restored'),'No count mismatch in archive preview');
    if(restore.disabled!==true||(await library.listLocalCopies()).length!==0)throw Error('Count mismatch wrote data');
    if(!result.textContent.includes(fixture.label+' local backup'))throw Error('Wrong detected archive format');
    setExpected(fixture.hashes.length);
    if(restore.disabled)throw Error('Expected count did not authorize verified preview');
    restore.click();
    await wait(()=>result.textContent.includes('No scripts were installed.'),'No restore receipt');
    const copies=await library.listLocalCopies();
    if(copies.length!==fixture.hashes.length)throw Error('Wrong number of restored originals');
    const missing=copies[0].id;
    // These are synthetic originals from a verified disposable manager export.
    await dropFixtureSource(missing);
    const audit=document.getElementById('library-audit');
    const auditStatus=document.getElementById('library-audit-status');
    audit.click();
    await wait(()=>auditStatus.textContent.startsWith((copies.length-1)+' of '+copies.length+' originals matched'), 'Missing source was not identified');
    if(!document.getElementById('library-audit-issues').textContent.includes(missing.slice(0,12))||
       await library.readLocalCopy(missing)!==undefined)throw Error('Integrity check changed or mislabeled an original');
    chooseArchive();
    await wait(()=>!restore.disabled,'Verified archive could not be restored again');
    restore.click();
    await wait(()=>result.textContent.includes('1 missing original recovered.'),'No isolated source recovery receipt');
    if(JSON.stringify(await library.listLocalCopies())!==JSON.stringify(copies))
      throw Error('Recovering original bytes changed the library metadata');
    const hashes=[];
    for(const copy of copies){
      const stored=await library.readLocalCopy(copy.id);
      hashes.push(await digest(stored));
      await library.removeLocalCopy(copy.id);
    }
    if(JSON.stringify(hashes.sort())!==JSON.stringify(fixture.hashes))throw Error('An original script changed');
    await reply('archive-verified',fixture.label);
  }
}catch(error){await reply('failed',String(error));}
