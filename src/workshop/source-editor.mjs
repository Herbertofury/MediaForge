export const DRAFT_LIMIT=256*1024;
const endOfLine={lf:'\n',crlf:'\r\n',cr:'\r'};

// Acorn reports one-based JavaScript line and UTF-16 column positions.
export function draftDiagnosticOffset(text,line,column){
  if(!Number.isInteger(line)||line<1||!Number.isInteger(column)||column<1)return null;
  const endings=/\r\n|[\r\n\u2028\u2029]/gu;
  let start=0;
  for(let n=1;n<line;n++){
    if(!endings.exec(text))return null;
    start=endings.lastIndex;
  }
  const next=endings.exec(text);
  const offset=start+column-1;
  return offset<=(next?.index??text.length)?offset:null;
}

export function openSourceDraft(bytes){
  if(!(bytes instanceof ArrayBuffer)||bytes.byteLength<1||bytes.byteLength>DRAFT_LIMIT)throw Error('Choose a UTF-8 file between 1 byte and 256 KiB.');
  let text;
  try {text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}
  catch {throw Error('Only complete UTF-8 text can be edited.');}
  if(text.includes('\0'))throw Error('Binary files cannot be edited.');
  const bom=text.startsWith('\uFEFF');
  if(bom)text=text.slice(1);
  const seen=new Set();
  const normalized=text.replace(/\r\n|\n|\r/g,token=>{
    seen.add(token==='\r\n'?'crlf':token==='\r'?'cr':'lf');return '\n';
  });
  const endings=seen.size>1?'mixed':seen.size?[...seen][0]:'none';
  return {original:bytes,normalized,endings,bom};
}

export function exportSourceDraft(draft,text,requested){
  if(!draft||typeof text!=='string'||text.length>DRAFT_LIMIT||text.includes('\0')||text.includes('\r'))
    throw Error('Use plain text up to 256 KiB.');
  if(requested==='preserve'&&text===draft.normalized)return draft.original;
  if(requested==='preserve'&&draft.endings==='mixed')throw Error('Choose an output line ending for this edited mixed-ending file.');
  const output=requested==='preserve'?(draft.endings==='none'?'lf':draft.endings):requested;
  const ending=endOfLine[output];
  if(!Object.hasOwn(endOfLine,output))throw Error('Choose a supported line ending.');
  if(/\p{Surrogate}/u.test(text))throw Error('The draft contains a broken Unicode character.');
  const bytes=new TextEncoder().encode((draft.bom?'\uFEFF':'')+text.replace(/\n/g,()=>ending)).buffer;
  if(!bytes.byteLength||bytes.byteLength>DRAFT_LIMIT)throw Error('Output must be between 1 byte and 256 KiB.');
  return bytes;
}
