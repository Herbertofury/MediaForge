export const SOURCE_LIMIT=256*1024;
const LINE_LIMIT=12000;
const CELL_LIMIT=1000000;
const DISPLAY_ROWS=80;
const DISPLAY_CHARS=2000;

function lines(input){
  if(!(input instanceof ArrayBuffer)||!input.byteLength||input.byteLength>SOURCE_LIMIT)throw Error('Choose both complete UTF-8 files up to 256 KiB each.');
  let text;
  try {text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(input);}
  catch {throw Error('Both files must be valid UTF-8.');}
  if(text.includes('\0'))throw Error('Binary files are not supported.');
  const result=[];
  for(const match of text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)){
    if(!match[0])continue;
    if(result.length>=LINE_LIMIT)throw Error('More than 12,000 lines in one file. No partial comparison was generated.');
    result.push(match[0]);
  }
  return result;
}

function preview(line){
  const ending=line.endsWith('\r\n')?'CRLF':line.endsWith('\n')?'LF':line.endsWith('\r')?'CR':'No line ending';
  const raw=line.slice(0,ending==='CRLF'?-2:ending==='No line ending'?undefined:-1);

  const displayed=raw.slice(0,DISPLAY_CHARS).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\uFEFF]/gu,
    character=>'⟪U+'+character.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0')+'⟫');
  return {ending,text:displayed.slice(0,DISPLAY_CHARS),clipped:raw.length>DISPLAY_CHARS||displayed.length>DISPLAY_CHARS};
}

export function compareSource(before,after){
  const a=lines(before),b=lines(after);
  let start=0,endA=a.length,endB=b.length;
  while(start<endA&&start<endB&&a[start]===b[start])start++;
  while(endA>start&&endB>start&&a[endA-1]===b[endB-1]){endA--;endB--;}
  const lenA=endA-start,lenB=endB-start, stride=lenB+1;
  if(lenA&&lenB&&(lenA+1)*stride>CELL_LIMIT)
    return {state:'too-complex',beforeLines:a.length,afterLines:b.length};
  const rows=[];let added=0,removed=0;
  const append=(kind,row,index)=>{
    if(kind==='added')added++;else removed++;
    if(rows.length<DISPLAY_ROWS)rows.push({kind,line:index+1,...preview(row)});
  };
  if(!lenA||!lenB){
    for(let i=start;i<endA;i++)append('removed',a[i],i);
    for(let i=start;i<endB;i++)append('added',b[i],i);
  } else {
    const score=new Uint16Array((lenA+1)*stride);
    for(let i=lenA-1;i>=0;i--){
      for(let j=lenB-1;j>=0;j--){
        const n=i*stride+j;
        score[n]=a[start+i]===b[start+j]?1+score[n+stride+1]:Math.max(score[n+stride],score[n+1]);
      }
    }
    let i=0,j=0;
    while(i<lenA||j<lenB){
      if(i<lenA&&j<lenB&&a[start+i]===b[start+j]){i++;j++;continue;}
      if(i<lenA&&(j===lenB||score[(i+1)*stride+j]>=score[i*stride+j+1])){
        append('removed',a[start+i],start+i);i++;
      } else {append('added',b[start+j],start+j);j++;}
    }
  }
  return {state:added||removed?'changed':'same',added,removed,rows};
}
