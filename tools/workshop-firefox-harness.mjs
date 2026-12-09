async function verify() {
  const frame=document.createElement('iframe');
  document.body.append(frame);
  const load=src=>new Promise(resolve=>{
    frame.addEventListener('load',resolve,{once:true});
    frame.src=src;
  });
  await load(chrome.runtime.getURL('sidepanel.html'));
  const settings=await new Promise((resolve,reject)=>chrome.runtime.sendMessage({type:'mfgx:getSettings'}, answer=>{
    if(chrome.runtime.lastError){reject(Error(chrome.runtime.lastError.message));return;}
    resolve(answer?.ok===true && answer.settings?.folder==='Firefox proof output');
  }));
  const link=frame.contentDocument.querySelector('a[href="workshop.html"]');
  if(!settings || !link) throw Error('Sidebar settings or Workshop entry missing');
  // The extension trusts only a top-level sidebar for this command.
  const embedded=await new Promise(resolve=>chrome.runtime.sendMessage({type:'mfgx:download',
    record:{url:RECEIPT+'/original.png'}},resolve));
  if(embedded?.ok!==false || embedded?.error!=='Untrusted sender.')throw Error('Wrong document was not refused');
  const sourceTab=Number(new URL(location.href).searchParams.get('sourceTab'));
  const workshopUrl=new URL(link.href);
  workshopUrl.searchParams.set('sourceTab',String(sourceTab));
  await load(workshopUrl.href);
  const doc=frame.contentDocument;
  if(doc.querySelectorAll('.catalog .listing').length!==7) throw Error('Catalog missing');
  const views=['view-profile','local-library','source-editor','performance'];
  doc.documentElement.style.fontSize='200%';
  for(const id of views)doc.getElementById(id).open=true;
  for(const width of [320,1120]){
    frame.style.width=width+'px';
    const viewport=frame.contentWindow.innerWidth;
    const search=doc.getElementById('catalog-search');
    const file=doc.getElementById('source-editor-file');
    const size=parseFloat(frame.contentWindow.getComputedStyle(search).fontSize);
    if(viewport!==width || doc.documentElement.scrollWidth>viewport ||
        file.getBoundingClientRect().right>viewport || size<28)
      throw Error('Enlarged text overflow at '+width+': '+JSON.stringify({
        viewport,scrollWidth:doc.documentElement.scrollWidth,right:file.getBoundingClientRect().right,size}));
  }
  frame.style.removeProperty('width');
  doc.documentElement.style.removeProperty('font-size');
  for(const id of views)doc.getElementById(id).open=false;
  const status=doc.getElementById('preset-status');
  const text=await new Promise((resolve,reject)=>{
    const finish=()=>{
      const value=status.textContent;
      if(!value.includes('Keyword shape:')) return;
      observer.disconnect();clearTimeout(timeout);resolve(value);
    };
    const observer=new MutationObserver(finish);
    const timeout=setTimeout(()=>{observer.disconnect();reject(Error(status.textContent||'Preview timed out'));},6500);
    observer.observe(status,{childList:true});
    const records=[{type:'Fixture',sites:[
      {name:'Keyword',url:'https://example.invalid/search?q=%s'},
      {name:'Bookmark',url:'https://example.invalid/docs'},
      {name:'Advanced',url:'https://example.invalid/#p{input=%s}',headers:{authorization:'secret-fixture'}}
    ]}];
    const file=new File([JSON.stringify(records)],'preset.json',{type:'application/json'});
    const transfer=new DataTransfer();transfer.items.add(file);
    doc.getElementById('preset-file').files=transfer.files;
    doc.getElementById('preset-form').requestSubmit();
  });
  const area=doc.getElementById('preset-results');
  if(area.querySelectorAll('li').length!==3 || area.querySelector('a,img') || area.textContent.includes('secret-fixture') ||
    !text.includes('Keyword shape: 1') || !text.includes('Bookmark shape: 1') || !text.includes('Advanced / unsupported: 1')) throw Error('Unexpected local review result');
  const library=await import('./src/workshop/local-library.mjs');
  const body='// ==UserScript==\r\n// @name Firefox receipt \u2603\r\n// ==/UserScript==\r\nwindow.workshopBackupExecuted=true;\r\n';
  const bytes=new TextEncoder().encode(body);
  const {id}=await library.fingerprintLocalBytes(bytes.buffer);
  const base64=btoa(String.fromCharCode(...bytes));
  const libraryPanel=doc.getElementById('local-library');
  const backupStatus=doc.getElementById('backup-status');
  const backupInput=doc.getElementById('backup-file');
  const backupRestore=doc.getElementById('backup-restore');
  const phase=new URL(location.href).searchParams.get('phase');
  if(!['install','update'].includes(phase))throw Error('Expected a real fixture install or update phase');
  const before=await library.listLocalCopies();
  if(before.length!==(phase==='update'?1:0))throw Error('Draft not durably retained or unexpectedly present');
  libraryPanel.open=true;
  doc.getElementById('inactive-backup').open=true;
  function acceptText(prefix,action) {
    return new Promise((resolve,reject)=>{
      const observer=new MutationObserver(()=>{
        if(!backupStatus.textContent.startsWith(prefix)) return;
        observer.disconnect();clearTimeout(timeout);resolve();
      });
      const timeout=setTimeout(()=>{observer.disconnect();reject(Error(backupStatus.textContent||'Backup timed out'));},5000);
      observer.observe(backupStatus,{childList:true,subtree:true,characterData:true});
      action();
    });
  }
  function choose(digest) {
    const file=new File([JSON.stringify({format:'mediaforge-inactive-library',version:1,files:[{sha256:digest,base64}]})],
      'backup.json',{type:'application/json'});
    const transfer=new DataTransfer();transfer.items.add(file);
    backupInput.files=transfer.files;
    backupInput.dispatchEvent(new Event('change',{bubbles:true}));
  }
  await acceptText('A backup file does not match its fingerprint.',()=>choose('0'.repeat(64)));
  if(!backupRestore.disabled || (await library.listLocalCopies()).length!==before.length)throw Error('Corrupt backup was restorable');
  await acceptText('1 verified inactive copy.',()=>choose(id));
  if(backupRestore.disabled || (await library.listLocalCopies()).length!==before.length)throw Error('Preview wrote a draft or restore stayed disabled');
  const expected=phase==='update'?'0 restored inactive; 1 already saved.':'1 restored inactive; 0 already saved.';
  await acceptText(expected,()=>doc.getElementById('backup-form').requestSubmit());
  const originals=await library.listLocalCopies();
  const restored=await library.readLocalCopy(id);
  if(originals.length!==1 || originals[0].id!==id ||
    new TextDecoder().decode(restored)!==body || frame.contentWindow.workshopBackupExecuted ||
    JSON.parse(await library.exportInactiveBackup()).files[0]?.base64!==base64) throw Error('Inactive originals changed');
  await acceptText('Backup saved. No approvals or settings included.',()=>doc.getElementById('backup-download').click());
  let selectiveManagerRestore=false;
  if (MANAGER_ZIP) {
    const binary=Uint8Array.from(atob(MANAGER_ZIP.archive),c=>c.charCodeAt(0));
    const loadArchive=()=>acceptText('2 verified inactive copies.',()=>{
      const transfer=new DataTransfer();
      transfer.items.add(new File([binary],'greasemonkey-4-fixture.zip',{type:'application/zip'}));
      backupInput.files=transfer.files;
      backupInput.dispatchEvent(new Event('change',{bubbles:true}));
    });
    await loadArchive();
    if(!backupStatus.textContent.includes('Greasemonkey 4 local backup') || (await library.listLocalCopies()).length!==1)
      throw Error('Greasemonkey preview wrote library state or did not identify the export');
    await acceptText('2 restored inactive; 0 already saved.',()=>doc.getElementById('backup-form').requestSubmit());
    for(const row of MANAGER_ZIP.expected){
      const exact=await library.readLocalCopy(row.sha256);
      if(!exact || btoa(String.fromCharCode(...new Uint8Array(exact)))!==row.base64)
        throw Error('Firefox Greasemonkey bytes differed from their expected original');
      await library.removeLocalCopy(row.sha256);
    }
    if((await library.listLocalCopies()).length!==1)throw Error('Unexpected Greasemonkey companion or missing existing draft');
    const choiceGroup=doc.getElementById('backup-restore-choices');
    if(choiceGroup){
      await loadArchive();
      const [included,excluded]=MANAGER_ZIP.expected;
      const toggle=choiceGroup.querySelector('input[data-restore-copy="'+excluded.sha256+'"]');
      const selectAll=doc.getElementById('backup-restore-all');
      if(!toggle?.checked||!selectAll.checked)throw Error('Verified archive choices were not selected by default');
      toggle.click();
      if(!selectAll.indeterminate||backupRestore.disabled)throw Error('Firefox did not reflect one selected copy');
      const expectedCount=doc.getElementById('backup-expected-count');
      const setCount=value=>{
        expectedCount.value=value;
        expectedCount.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
      };
      setCount('1');
      if(!backupRestore.disabled||!(await library.readLocalCopy(id))||(await library.listLocalCopies()).length!==1)
        throw Error('Selected count replaced the whole archive count or changed the draft');
      setCount('2');
      if(backupRestore.disabled)throw Error('Verified archive count could not authorize subset');
      await acceptText('1 restored inactive; 0 already saved.',()=>doc.getElementById('backup-form').requestSubmit());
      const chosen=await library.readLocalCopy(included.sha256);
      if(!chosen||btoa(String.fromCharCode(...new Uint8Array(chosen)))!==included.base64||
        await library.readLocalCopy(excluded.sha256)||(await library.listLocalCopies()).length!==2||
        frame.contentWindow.workshopBackupExecuted) throw Error('Selective archive restore changed bytes, selection, or execution state');
      await library.removeLocalCopy(included.sha256);
      if((await library.listLocalCopies()).length!==1||!(await library.readLocalCopy(id)))
        throw Error('Selective archive restore did not preserve the earlier draft');
      selectiveManagerRestore=true;
    }
  }
  if(FULL_LIBRARY&&phase==='install'){
    const originalIds=[id];
    for(let i=1;i<120;i++){
      const header='// ==UserScript==\r\n// @name Firefox library copy '+i+'\r\n// ==/UserScript==\r\n// ';
      const candidate=await library.previewLibraryFile(new Blob([header+'A'.repeat(40960-header.length)]));
      if(await library.saveLocalCopy(candidate)!=='saved')throw Error('Could not seed full library fixture');
      originalIds.push(candidate.entry.id);
    }
    const full=await library.exportInactiveBackup();
    const manifest=JSON.parse(full);
    if(manifest.version!==2||manifest.files.length!==120||full.length<=4*1024*1024)
      throw Error('Firefox did not export a complete version 2 backup');
    const chooseFull=json=>{
      const transfer=new frame.contentWindow.DataTransfer();
      transfer.items.add(new frame.contentWindow.File([json],'complete-library.json',{type:'application/json'}));
      backupInput.files=transfer.files;
      backupInput.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
    };
    const count=doc.getElementById('backup-expected-count');
    count.value='';
    count.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
    for(const key of originalIds.slice(1))await library.removeLocalCopy(key);
    manifest.files.at(-1).sha256='0'.repeat(64);
    await acceptText('A backup file does not match its fingerprint.',()=>chooseFull(JSON.stringify(manifest)));
    if(!backupRestore.disabled||(await library.listLocalCopies()).length!==1)
      throw Error('Corrupt full backup changed the earlier Firefox draft');
    await acceptText('120 verified inactive copies.',()=>chooseFull(full));
    if(backupRestore.disabled||(await library.listLocalCopies()).length!==1)
      throw Error('Reviewing full backup changed the earlier Firefox draft');
    await acceptText('119 restored inactive; 1 already saved.',()=>doc.getElementById('backup-form').requestSubmit());
    const entries=await library.listLocalCopies();
    if(entries.length!==120)throw Error('Missing restored Firefox library copies');
    for(const key of originalIds){
      const restored=await library.readLocalCopy(key);
      const hash=restored&&[...new Uint8Array(await crypto.subtle.digest('SHA-256',restored))]
        .map(byte=>byte.toString(16).padStart(2,'0')).join('');
      if(hash!==key)throw Error('Restored original bytes changed in Firefox');
      if(key!==id)await library.removeLocalCopy(key);
    }
    if(frame.contentWindow.workshopBackupExecuted)throw Error('A restored file ran');
  }
  const start=RECEIPT+'/fixture-start', next=RECEIPT+'/fixture-next';
  const statusNext=doc.getElementById('chapter-next-status');
  const until=async (check)=>{
    for(let i=0;i<80;i++){if(await check())return;await new Promise(r=>setTimeout(r,30));}
    throw Error('Next link could not be verified: '+statusNext.textContent);
  };
  let savedListings,savedListingReview;
  const shelf=doc.getElementById('saved-catalog');
  if(shelf){
    const {readSaved,setSaved}=await import('./src/workshop/catalog-saved.mjs');
    const row={source:'gitlab',name:'Firefox catalog fixture',url:'https://gitlab.com/fixture/catalog/source'};
    const storage=frame.contentWindow.localStorage;
    if(phase==='install'){
      if(readSaved(storage).length)throw Error('Fresh Firefox shelf is not empty');
      setSaved(storage,row,true);
    }
    doc.getElementById('catalog-remote').open=true;
    shelf.open=true;
    await until(()=>shelf.querySelector('#saved-catalog-rows li a')?.href===row.url);
    const a=shelf.querySelector('#saved-catalog-rows li a');
    if(a.textContent!==row.name||a.rel!=='noopener noreferrer'||
       !shelf.querySelector('#saved-catalog-rows li').textContent.includes('GitLab'))
      throw Error('Saved Firefox listing lost canonical provenance');
    const search=doc.getElementById('saved-catalog-search');
    const file=doc.getElementById('saved-catalog-import');
    if(search&&file){
      const realm=doc.defaultView;
      const item=shelf.querySelector('#saved-catalog-rows > li');
      search.value='absent saved listing';
      search.dispatchEvent(new realm.Event('input',{bubbles:true}));
      if(!item.hidden)throw Error('Firefox did not hide the nonmatching saved listing');
      search.value='GitLab';
      search.dispatchEvent(new realm.Event('input',{bubbles:true}));
      if(item.hidden||item.querySelector('a')!==a)throw Error('Firefox replaced or lost its matching saved listing');
      doc.getElementById('saved-catalog-backup').open=true;
      const nextRow={source:'github',name:'Firefox portable trial',url:'https://github.com/fixture/portable'};
      const transfer=new realm.DataTransfer();
      transfer.items.add(new realm.File([JSON.stringify({format:'mediaforge-saved-listings',version:1,listings:[nextRow]})],'saved.json'));
      file.files=transfer.files;
      file.dispatchEvent(new realm.Event('change',{bubbles:true}));
      const status=doc.getElementById('saved-catalog-backup-status');
      const review=doc.getElementById('saved-catalog-review');
      await until(()=>status.textContent.startsWith('1 listing ready'));
      if(review.querySelector('a')||!review.textContent.includes(nextRow.url)||readSaved(storage).length!==1)
        throw Error('Firefox backup review changed storage or rendered a live link');
      doc.getElementById('saved-catalog-discard').click();
      if(review.children.length!==0||readSaved(storage)[0]?.url!==row.url)
        throw Error('Discarding Firefox backup review changed the shelf');
      savedListingReview=true;
    }
    if(phase==='update'){
      shelf.querySelector('#saved-catalog-rows li button').click();
      await until(()=>readSaved(storage).length===0&&!shelf.querySelector('#saved-catalog-rows li'));
    }
    savedListings=phase==='install'?'reviewed':'retained-and-removed';
  }
  await until(async()=>(await browser.tabs.get(sourceTab)).status==='complete');
  doc.getElementById('chapter-export').open=true;

  const chapterStatus=doc.getElementById('chapter-status');
  doc.getElementById('article-read').click();
  await until(()=>chapterStatus.textContent.startsWith('Review the article'));
  const draftText=doc.getElementById('chapter-text').value;
  if(draftText!=='Firefox reader fixture\n\nKeep & preserve <img src=https://never-load.invalid/.> as text.')
    throw Error('Unexpected article text: '+draftText);
  const chapterDiscard=doc.getElementById('chapter-discard');
  if(chapterDiscard){
    const title=doc.getElementById('chapter-title');
    title.value='Temporary edited Firefox title';
    doc.getElementById('article-read').click();
    await until(()=>chapterStatus.textContent.startsWith('Add or discard this chapter preview'));
    if(title.value!=='Temporary edited Firefox title'||doc.getElementById('chapter-text').value!==draftText)
      throw Error('Repeated read lost the Firefox preview');
    chapterDiscard.click();
    if(!doc.getElementById('chapter-form').hidden||doc.getElementById('chapter-rows').children.length)
      throw Error('Firefox discard wrote a chapter');
    doc.getElementById('article-read').click();
    await until(()=>chapterStatus.textContent.startsWith('Review the article'));
  }
  doc.getElementById('chapter-form').requestSubmit();
  await until(()=>chapterStatus.textContent.startsWith('Added to this tab'));
  doc.getElementById('chapter-download-html').click();
  await until(()=>chapterStatus.textContent.startsWith('Offline reader saved.'));
  const offlineEpub=doc.getElementById('chapter-download-epub');
  if(offlineEpub){
    offlineEpub.click();
    await until(()=>chapterStatus.textContent.startsWith('Offline EPUB saved.'));
  }
  const chapterProject=doc.getElementById('chapter-project');
  if(chapterProject){
    chapterProject.open=true;
    doc.getElementById('chapter-project-save').click();
    const pstatus=doc.getElementById('chapter-project-status');
    await until(()=>pstatus.textContent.startsWith('Chapter project saved.'));
    const project={format:'mediaforge-chapter-project',version:1,chapters:[
      {name:'Firefox resumed chapter',host:'127.0.0.1',text:'Reviewed backup text <script>stays inert</script>.'}]};
    const picker=doc.getElementById('chapter-project-file');
    const files=new frame.contentWindow.DataTransfer();
    files.items.add(new frame.contentWindow.File([JSON.stringify(project)],'project.json',{type:'application/json'}));
    picker.files=files.files;
    picker.dispatchEvent(new frame.contentWindow.Event('change',{bubbles:true}));
    await until(()=>pstatus.textContent==='1 chapters ready to review. Nothing was added.');
    if(doc.querySelectorAll('#chapter-rows > li').length!==1)throw Error('Project preview changed the draft');
    doc.getElementById('chapter-project-add').click();
    await until(()=>pstatus.textContent.startsWith('1 added, 0 exact duplicates skipped.'));
    if(doc.querySelectorAll('#chapter-rows > li').length!==2)throw Error('Reviewed project did not merge');
  }
  doc.getElementById('chapter-navigation').open=true;
  const customNext=doc.getElementById('chapter-next-selector');
  if(customNext){
    customNext.value='a.fixture-next';
    customNext.dispatchEvent(new frame.contentWindow.Event('input',{bubbles:true}));
  }
  doc.getElementById('chapter-next-find').click();
  await until(()=>doc.getElementById('chapter-next-destination').textContent===next);
  if((await browser.tabs.get(sourceTab)).url!==start)throw Error('Preview navigated');
  const count=doc.querySelectorAll('#chapter-rows li').length;
  doc.getElementById('chapter-next-preview').click();
  await until(async()=>(await browser.tabs.get(sourceTab)).url===next);
  await until(()=>statusNext.textContent==='Next article ready to review. Nothing was added.');
  if(doc.getElementById('chapter-text').value!=='Reviewed next page\n\nExact text from the new document.'||
    doc.querySelectorAll('#chapter-rows li').length!==count)throw Error('Next article altered the chapter draft or previewed different text');
  return {verified:true,settings:true,catalog:7,presetRows:3,textReflow:[320,1120],reviewedNext:true,offlineReader:true,managerZip:Boolean(MANAGER_ZIP),inactiveBackup:phase==='update'?'retained':'restored',
    ...(FULL_LIBRARY&&phase==='install'?{fullLibrary:true}:{}),
    ...(selectiveManagerRestore?{selectiveManagerRestore:true}:{}),
    ...(chapterProject?{chapterProject:true}:{}),...(offlineEpub?{offlineEpub:true}:{}),...(customNext?{customNext:true}:{}),...(savedListings?{savedListings}:{}),
    ...(savedListingReview?{savedListingReview:true}:{}),...(chapterDiscard?{chapterPreviewProtection:true}:{})};
}
const report=await verify().catch(error=>({verified:false,reason:String(error).slice(0,200)}));
await fetch(RECEIPT,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(report),credentials:'omit'});
