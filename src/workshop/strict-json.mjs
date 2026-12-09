// JSON.parse validates JSON grammar; this separate lexical pass refuses
// ambiguous duplicate keys (including escaped spellings) and excessive nesting.
function verifyKeys(text,errors){
  const stack=[];
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(c==='{'||c==='['){
      if(stack.length>=64)throw Error(errors.tooDeep);
      stack.push(c==='{'?new Set():null);
    }else if(c==='}'||c===']')stack.pop();
    else if(c==='"'){
      const start=i++;
      for(;text[i]!=='"';i++)if(text[i]==='\\')i++;
      let next=i+1;
      while(text[next]===' '||text[next]==='\t'||text[next]==='\n'||text[next]==='\r')next++;
      if(text[next]!==':')continue;
      const key=JSON.parse(text.slice(start,i+1)),seen=stack.at(-1);
      if(seen.has(key))throw Error(errors.duplicate);
      seen.add(key);
    }
  }
}
export function parseStrictJSON(bytes,errors){
  let text;
  try {text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch {throw Error(errors.invalid);}
  return parseStrictJSONText(text,errors);
}
export function parseStrictJSONText(text,errors){
  let data;
  try {data=JSON.parse(text);}
  catch {throw Error(errors.invalid);}
  verifyKeys(text,errors);
  return data;
}
