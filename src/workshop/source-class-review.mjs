import {parse} from '../../vendor/acorn/acorn.mjs';
import {compareUserscriptMetadata} from './script-metadata.js';

const sourceLimit=64*1024;
const statementLimit=1500;
const cap=12;
const className=/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/u;
const prop=(node,name)=>node?.type==='MemberExpression'&&!node.optional&&!node.computed&&node.property.name===name;

function directClassWrites(text){
  let program;
  try{program=parse(text,{ecmaVersion:'latest',sourceType:'script',locations:true});}
  catch{return null;}
  if(program.body.length>statementLimit)return null;
  const writes=new Map();
  for(const statement of program.body){
    const call=statement.type==='ExpressionStatement'?statement.expression:null;
    if(call?.type!=='CallExpression'||call.optional)continue;
    const method=prop(call.callee,'add')?'add':prop(call.callee,'remove')?'remove':null;
    if(!method||call.arguments.length!==1)continue;
    const token=call.arguments[0];
    if(token.type!=='Literal'||typeof token.value!=='string'||!className.test(token.value))continue;
    const classes=call.callee.object;
    if(!prop(classes,'classList'))continue;
    const root=classes.object;
    if(!(prop(root,'documentElement')||prop(root,'body'))||
        root.object.type!=='Identifier'||root.object.name!=='document')continue;
    const key=root.property.name+':'+token.value;
    const entry=writes.get(key)||{};
    entry[method]??=call.loc.start.line;
    writes.set(key,entry);
  }
  return writes;
}

/** Static, local clues for different scripts which declare the same page. */
export function compareDeclaredClassWrites(before,after,page){
  if(!page)return null;
  if(before.byteLength>sourceLimit||after.byteLength>sourceLimit)return {state:'large'};
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let current,proposed;
  try{current=decoder.decode(before);proposed=decoder.decode(after);}catch{return {state:'unknown'};}
  const scope=compareUserscriptMetadata(current,proposed,page);
  if(scope.status!=='compared'||scope.pageReview?.invalid||
     [scope.pageReview?.current,scope.pageReview?.proposed].some(result=>!result||result==='unsupported'))
    return {state:'unknown'};
  if(scope.pageReview.current!=='matches'||scope.pageReview.proposed!=='matches')return {state:'separate'};
  if(!scope.identityChanged)return {state:'same-identity'};
  const first=directClassWrites(current),second=directClassWrites(proposed);
  if(!first||!second)return {state:'unknown'};
  let total=0;
  const rows=[];
  for(const [key,value] of first){
    const other=second.get(key);
    if(!other)continue;
    for(const left of ['add','remove']){
      const right=left==='add'?'remove':'add';
      if(!value[left]||!other[right])continue;
      total++;
      if(rows.length===cap)continue;
      const [root,name]=key.split(':');
      rows.push({root,name,current:{action:left,line:value[left]},proposed:{action:right,line:other[right]}});
    }
  }
  return {state:'checked',total,rows};
}
