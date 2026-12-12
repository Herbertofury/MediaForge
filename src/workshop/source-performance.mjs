// Source-shape hints, not an execution profile or a claim that a script freezes.
const cap = 24;
const visitLimit = 60000;
const flag = (object,field) => object?.type==='ObjectExpression' && object.properties.some(
  property => property.type==='Property' && !property.computed &&
    (property.key.name===field || property.key.value===field) &&
    property.value.type==='Literal' && property.value.value===true
);
const ident=(node,name)=>node?.type==='Identifier'&&node.name===name;
function member(node,property){
  return node?.type==='MemberExpression' &&
    (node.computed ? node.property.type==='Literal'&&node.property.value===property : ident(node.property,property));
}
const layoutProperties = new Set(['offsetWidth','offsetHeight','clientWidth','clientHeight','scrollWidth','scrollHeight']);
const layoutStyleProperties=new Set([
  'width','height','minWidth','maxWidth','minHeight','maxHeight',
  'padding','paddingTop','paddingRight','paddingBottom','paddingLeft',
  'margin','marginTop','marginRight','marginBottom','marginLeft',
  'borderWidth','fontSize','lineHeight','display','position','boxSizing',
]);
const propertyName=node=>node?.computed
  ? node.property.type==='Literal'?node.property.value:null
  : node?.property?.name;
function documentElementRoot(node){
  return (member(node,'documentElement')||member(node,'body'))&&ident(node.object,'document');
}
function globalCall(node,name){
  return ident(node,name)||(member(node,name)&&(ident(node.object,'window')||ident(node.object,'globalThis')));
}
function documentRoot(node) {
  return ident(node,'document') ||
    (member(node,'documentElement') || member(node,'body')) && ident(node.object,'document');
}
const callback = node=>node?.type==='ArrowFunctionExpression'||node?.type==='FunctionExpression';
function interval(node) {
  return node?.type==='CallExpression' && (ident(node.callee,'setInterval') ||
    member(node.callee,'setInterval')&&(ident(node.callee.object,'window')||ident(node.callee.object,'globalThis')));
}
const frequentEvents=new Set(['scroll','pointermove','mousemove','touchmove','wheel','resize']);
function eventTarget(node){
  return globalCall(node,'addEventListener')||
    member(node,'addEventListener')&&documentRoot(node.object);
}
function literalEvent(node){
  return node?.type==='Literal'&&typeof node.value==='string'?node.value:null;
}
function callbackTrigger(node,index){
  if(index===0){
    if(interval(node))return 'loop';
    if(node.type==='NewExpression'&&globalCall(node.callee,'MutationObserver'))return 'mutation';
  }
  if(index===1&&node.type==='CallExpression'&&eventTarget(node.callee)&&
     frequentEvents.has(literalEvent(node.arguments[0])))return 'event';
  return null;
}
function repeatingField(node,key) {
  switch(node.type) {
    case 'ForStatement': return key==='body'||key==='test'||key==='update';
    case 'ForInStatement':
    case 'ForOfStatement': return key==='body';
    case 'WhileStatement':
    case 'DoWhileStatement': return key==='body'||key==='test';
    default: return false;
  }
}
function queue(stack,child,trigger,direct=null,writeOnly=false) {
  if(typeof child?.type!=='string')return;
  // Do not inherit repetition through a function declaration. Only known
  // inline callbacks start a new repeat path; no data-flow inference.
  const source=direct||(trigger&&!callback(child)&&child.type!=='FunctionDeclaration'?trigger:null);
  stack.push(source?[child,!writeOnly,source]:child);
}
function markDirectSelfTimers(node,marked) {
  // Deliberately narrow: named functions with a plain direct statement.
  // No aliases, call graph, nested closures, inferred frequency or rewrite.
  const body=node.body?.type==='BlockStatement'?node.body.body:null;
  if(node.id?.type!=='Identifier'||!body?.length||body.length>128)return marked;
  const name=node.id.name;
  let direct=null;
  for(const statement of body){
    const call=statement.type==='ExpressionStatement'?statement.expression:
      statement.type==='ReturnStatement'?statement.argument:null;
    if(call?.type!=='CallExpression'||!globalCall(call.callee,'setTimeout')||
       !ident(call.arguments[0],name))continue;
    const delay=call.arguments[1];
    if(delay?.type==='Literal'&&typeof delay.value==='number'&&delay.value>=0&&delay.value<=1000)
      (direct??=[]).push(call);
  }
  if(!direct)return marked;
  const guarded=new Set([name,'setTimeout','window','globalThis']);
  if(node.params.some(param=>param.type!=='Identifier'||guarded.has(param.name)))return marked;
  for(const statement of body){
    if(statement.type==='VariableDeclaration'&&statement.declarations.some(row=>row.id.type!=='Identifier'||guarded.has(row.id.name)))return marked;
    if((statement.type==='FunctionDeclaration'||statement.type==='ClassDeclaration')&&guarded.has(statement.id?.name))return marked;
  }
  marked??=new WeakSet();
  for(const call of direct)marked.add(call);
  return marked;
}

function layoutReadRoot(node){
  if(node?.type==='MemberExpression'&&layoutProperties.has(propertyName(node))&&documentElementRoot(node.object))
    return node.object;
  if(node?.type==='CallExpression'){
    const {callee,arguments:args}=node;
    if(member(callee,'getBoundingClientRect')&&documentElementRoot(callee.object))return callee.object;
    if(globalCall(callee,'getComputedStyle')&&documentElementRoot(args[0]))return args[0];
  }
  return null;
}

function markAdjacentStyleReads(statements,marked){
  // Only adjacent direct statements in a bounded repeat block. No scope,
  // cascade, alias, function-call, or measured browser-layout inference.
  if(statements.length>128)return marked;
  for(let i=1;i<statements.length;i++){
    const a=statements[i-1],b=statements[i];
    const write=a.type==='ExpressionStatement'?a.expression:null;
    if(write?.type!=='AssignmentExpression'||write.operator!=='='||
       write.left.type!=='MemberExpression'||!layoutStyleProperties.has(propertyName(write.left))||
       !member(write.left.object,'style')||!documentElementRoot(write.left.object.object))continue;
    const read=b.type==='ExpressionStatement'?b.expression:
      b.type==='VariableDeclaration'&&b.declarations.length===1?b.declarations[0].init:null;
    const root=layoutReadRoot(read);
    if(!root||propertyName(root)!==propertyName(write.left.object.object))continue;
    marked??=new WeakSet();
    marked.add(read);
  }
  return marked;
}

function literalFetch(node){
  if(node?.type!=='CallExpression'||!globalCall(node.callee,'fetch')||node.arguments.length!==1)return null;
  const url=node.arguments[0];
  return url.type==='Literal'&&typeof url.value==='string'&&/^(?:https:\/\/|\/(?!\/)|\.{1,2}\/)/.test(url.value)?url.value:null;
}
function markParallelFetches(node,marked){
  if(node.type!=='CallExpression'||!member(node.callee,'all')||!ident(node.callee.object,'Promise')||node.arguments.length!==1)
    return marked;
  const list=node.arguments[0];
  if(list.type!=='ArrayExpression'||list.elements.length>128)return marked;
  const seen=new Map();
  for(const call of list.elements){
    const url=literalFetch(call);
    if(!url)continue;
    // Keep literal URL and receiver spelling local to this AST pass. Options,
    // aliased clients, nonliteral arguments and other batches are not compared.
    const client=call.callee.object?.name??'bare';
    let routes=seen.get(client);
    if(!routes){routes=new Set();seen.set(client,routes);}
    if(routes.has(url)){marked??=new WeakSet();marked.add(call);}
    else routes.add(url);
  }
  return marked;
}
function shape(node,repeated,memberRead){
  if(repeated&&memberRead&&layoutReadRoot(node))return 'repeated-layout-read';
  if((node.type==='WhileStatement'||node.type==='DoWhileStatement') &&
      node.test.type==='Literal'&&node.test.value===true ||
      node.type==='ForStatement'&&node.test===null) return 'open-loop';
  if(node.type!=='CallExpression')return null;
  const {callee,arguments:args}=node;
  if(repeated&&eventTarget(callee)&&literalEvent(args[0])&&callback(args[1]))
    return 'repeated-inline-listener';
  if(repeated&&literalFetch(node))
    return 'repeated-fetch';
  if(interval(node) && args[1]?.type==='Literal'&&typeof args[1].value==='number' &&
      args[1].value>=0 && args[1].value<=16) return 'short-interval';
  if(repeated&&member(callee,'querySelectorAll')&&documentRoot(callee.object))
    return 'repeated-document-query';
  if(member(callee,'querySelectorAll') && ident(callee.object,'document') &&
      args[0]?.type==='Literal' && typeof args[0].value==='string' && args[0].value.trim()==='*') return 'whole-document-query';
  if(member(callee,'observe')&&documentRoot(args[0])&&
      flag(args[1],'subtree')&&(flag(args[1],'attributes')||flag(args[1],'childList')||flag(args[1],'characterData'))) {
    return 'document-observer';
  }
  return null;
}
export function inspectPerformanceShapes(tree) {
  const stack=[tree], findings=[];
  let visited=0,count=0,selfTimers=null,styleReads=null,parallelFetches=null;
  while(stack.length && visited<visitLimit){
    const entry=stack.pop(), repeated=Array.isArray(entry), node=repeated?entry[0]:entry;
    const trigger=repeated?entry[2]:null;
    visited++;
    if(node.type==='FunctionDeclaration'||node.type==='FunctionExpression')selfTimers=markDirectSelfTimers(node,selfTimers);
    if(repeated&&node.type==='BlockStatement')styleReads=markAdjacentStyleReads(node.body,styleReads);
    parallelFetches=markParallelFetches(node,parallelFetches);
    const code=parallelFetches?.has(node)?'duplicate-parallel-fetch':styleReads?.has(node)?'repeated-layout-write-read':
      selfTimers?.has(node)?'self-scheduled-timeout':shape(node,repeated,!repeated||entry[1]);
    if(code){
      count++;
      if(findings.length<cap)findings.push({code,line:node.loc.start.line,column:node.loc.start.column+1,
        ...((trigger==='mutation'||trigger==='event')&&code.startsWith('repeated-')?{trigger}:{})});
    }
    // Traverse only Acorn AST nodes, in source order, without recursion.
    for(const key of Object.keys(node).reverse()){
      const value=node[key];
      if(Array.isArray(value)){
        const inherited=trigger||(repeatingField(node,key)?'loop':null);
        for(let i=value.length-1;i>=0;i--)queue(stack,value[i],inherited,
          key==='arguments'&&callback(value[i])?callbackTrigger(node,i):null);
      } else if(typeof value?.type==='string'){
        const writeOnly=key==='left'&&node.type==='AssignmentExpression'&&node.operator==='=';
        queue(stack,value,trigger||(repeatingField(node,key)?'loop':null),null,writeOnly);
      }
    }
  }
  return {findings,count,truncated:stack.length>0};
}
