const reply=async(stage,info='')=>fetch(RECEIPT,{method:'POST',headers:{'Content-Type':'text/plain'},body:JSON.stringify({stage,info})});
try {
  await reply('opened');
  const file=document.getElementById('source-editor-file');
  const panel=document.getElementById('source-editor');
  const field=document.getElementById('source-editor-text');
  const status=document.getElementById('source-editor-status');
  panel.open=true;
  const d=new DataTransfer();
  d.items.add(new File(['\uFEFF// ==UserScript==\r\n// @name Firefox editor\r\n// ==/UserScript==\r\nconst val=1;\r\n'],'fixture.user.js',{type:'text/javascript'}));
  file.files=d.files;file.dispatchEvent(new Event('change'));
  for(let i=0;i<50&&!field.value;i++)await new Promise(r=>setTimeout(r,25));
  await reply('loaded',status.textContent);
  if(!field.value.endsWith('const val=1;\n'))throw Error('Unexpected decoded source');
  field.value=field.value.replace('val=1','val=2');
  document.getElementById('source-editor-download').addEventListener('click',()=>void reply('click-dispatched'),{capture:true,once:true});
  document.getElementById('source-editor-download').click();
  await reply('download-requested',status.textContent);
} catch(error){await reply('failed',String(error));}
