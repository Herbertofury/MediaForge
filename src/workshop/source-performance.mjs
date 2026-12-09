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
function queue(stack,child,repeated,explicitCallback=false,writeOnly=false) {
  if(typeof child?.type!=='string')return;
  // Declaring a nested function isn't evidence that it is repeatedly
  // called. Only inline interval callbacks start their own repeat path.
  stack.push(explicitCallback||(repeated&&!callback(child)&&child.type!=='FunctionDeclaration')?[child,!writeOnly]:child);
}
function shape(node,repeated,memberRead){
  if(repeated && memberRead && node.type==='MemberExpression' && documentElementRoot(node.object) &&
      layoutProperties.has(node.computed ? node.property.value : node.property.name))
    return 'repeated-layout-read';
  if((node.type==='WhileStatement'||node.type==='DoWhileStatement') &&
      node.test.type==='Literal'&&node.test.value===true ||
      node.type==='ForStatement'&&node.test===null) return 'open-loop';
  if(node.type!=='CallExpression')return null;
  const {callee,arguments:args}=node;
  if(repeated&&((member(callee,'getBoundingClientRect')&&documentElementRoot(callee.object))||
      (globalCall(callee,'getComputedStyle')&&documentElementRoot(args[0]))))
    return 'repeated-layout-read';
  if(repeated&&globalCall(callee,'fetch')&&args.length===1&&args[0].type==='Literal'&&
      typeof args[0].value==='string'&&/^(?:https:\/\/|\/(?!\/)|\.{1,2}\/)/.test(args[0].value))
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
  let visited=0, count=0;
  while(stack.length && visited<visitLimit){
    const entry=stack.pop(), repeated=Array.isArray(entry), node=repeated?entry[0]:entry;
    visited++;
    const code=shape(node,repeated,!repeated||entry[1]);
    if(code){
      count++;
      if(findings.length<cap)findings.push({code,line:node.loc.start.line,column:node.loc.start.column+1});
    }
    // Traverse only Acorn AST nodes, in source order, without recursion.
    for(const key of Object.keys(node).reverse()){
      const value=node[key];
      if(Array.isArray(value)){
        const runsRepeatedly=repeated||repeatingField(node,key);
        for(let i=value.length-1;i>=0;i--)queue(stack,value[i],runsRepeatedly,key==='arguments'&&i===0&&callback(value[i])&&interval(node));
      } else if(typeof value?.type==='string'){
        const writeOnly=key==='left'&&node.type==='AssignmentExpression'&&node.operator==='=';
        queue(stack,value,repeated||repeatingField(node,key),false,writeOnly);
      }
    }
  }
  return {findings,count,truncated:stack.length>0};
}
