const reply=(stage,info='')=>fetch(RECEIPT,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({stage,info})});
try{
  const library=await import('./src/workshop/local-library.mjs');
  for(const name of FIXTURES){
    const file=await (await fetch(browser.runtime.getURL(name))).blob();
    const draft=await library.previewLibraryFile(file);
    if(await library.saveLocalCopy(draft)!=='saved')throw Error('Synthetic original was not saved.');
  }
  document.getElementById('local-library').open=true;
  document.getElementById('inactive-backup').open=true;
  document.getElementById('backup-source-zip').click();
  const status=document.getElementById('backup-status');
  for(let i=0;i<240;i++){
    const text=status.textContent;
    if(text==='Original scripts ZIP saved. No approvals or settings included.'){
      await reply('source-zip-saved');
      break;
    }
    if(i===239||text.includes('not confirmed')||text.includes('Could not'))throw Error('ZIP download: '+text);
    await new Promise(resolve=>setTimeout(resolve,50));
  }
}catch(error){await reply('failed',String(error));}
