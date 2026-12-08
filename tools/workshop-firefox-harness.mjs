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
  await load(link.href);
  const doc=frame.contentDocument;
  if(doc.querySelectorAll('.catalog .listing').length!==7) throw Error('Catalog missing');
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
  return {verified:true,settings:true,catalog:7,presetRows:3};
}
const report=await verify().catch(error=>({verified:false,reason:String(error).slice(0,200)}));
await fetch(RECEIPT,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify(report),credentials:'omit'});
