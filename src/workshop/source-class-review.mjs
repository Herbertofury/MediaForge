import {parse} from '../../vendor/acorn/acorn.mjs';
import {compareUserscriptMetadata} from './script-metadata.js';

const sourceLimit=64*1024;
const statementLimit=1500;
const cap=12;
const className=/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/u;
const prop=(node,name)=>node?.type==='MemberExpression'&&!node.optional&&!node.computed&&node.property.name===name;

function bindingIsDocument(pattern){
  const pending=[pattern];
  while(pending.length){
    const next=pending.pop();
    if(!next)continue;
    if(next.type==='Identifier'&&next.name==='document')return true;
    if(next.type==='AssignmentPattern')pending.push(next.left);
    else if(next.type==='RestElement')pending.push(next.argument);
    else if(next.type==='ArrayPattern'){
      for(const child of next.elements)pending.push(child);
    }else if(next.type==='ObjectPattern'){
      for(const property of next.properties)
        pending.push(property.type==='RestElement'?property.argument:property.value);
    }
  }
  return false;
}
function hasAmbiguousDocument(program){
  const top=new Set(program.body),pending=[...program.body];
  let visited=0;
  while(pending.length){
    if(++visited>12000)return true;
    const node=pending.pop();
    if(node.type==='FunctionDeclaration'){
      // A classic block function may also declare a program-scoped binding.
      if(node.id?.name==='document')return true;
      continue;
    }
    if(node.type==='ClassDeclaration'){
      if(top.has(node)&&node.id?.name==='document')return true;
      continue;
    }
    if(node.type==='FunctionExpression'||node.type==='ArrowFunctionExpression'||node.type==='ClassExpression')
      continue; // Independent scopes do not bind a top-level direct reference.
    if(node.type==='VariableDeclaration'&&(top.has(node)||node.kind==='var')&&
       node.declarations.some(({id})=>bindingIsDocument(id)))return true;
    for(const value of Object.values(node)){
      if(Array.isArray(value)){
        for(const child of value)if(typeof child?.type==='string')pending.push(child);
      }else if(typeof value?.type==='string')pending.push(value);
    }
  }
  return false;
}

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
  return writes.size&&hasAmbiguousDocument(program)?null:writes;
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
