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
    const transfer=new DataTransfer();
    transfer.items.add(new File([raw],'synthetic-manager-export.zip',{type:'application/zip'}));
    file.files=transfer.files;
    file.dispatchEvent(new Event('change'));
    await wait(()=>countState.textContent.includes('Nothing was restored'),'No count mismatch in archive preview');
    if(restore.disabled!==true||(await library.listLocalCopies()).length!==0)throw Error('Count mismatch wrote data');
    if(!result.textContent.includes(fixture.label+' local backup'))throw Error('Wrong detected archive format');
    setExpected(fixture.hashes.length);
    if(restore.disabled)throw Error('Expected count did not authorize verified preview');
    restore.click();
    await wait(()=>result.textContent.includes('No scripts were installed.'),'No restore receipt');
    const copies=await library.listLocalCopies();
    if(copies.length!==fixture.hashes.length)throw Error('Wrong number of restored originals');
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
