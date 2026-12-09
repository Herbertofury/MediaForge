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
function documentRoot(node) {
  return ident(node,'document') ||
    (member(node,'documentElement') || member(node,'body')) && ident(node.object,'document');
}
function shape(node){
  if((node.type==='WhileStatement'||node.type==='DoWhileStatement') &&
      node.test.type==='Literal'&&node.test.value===true ||
      node.type==='ForStatement'&&node.test===null) return 'open-loop';
  if(node.type!=='CallExpression')return null;
  const {callee,arguments:args}=node;
  const timer=ident(callee,'setInterval') ||
    member(callee,'setInterval')&&(ident(callee.object,'window')||ident(callee.object,'globalThis'));
  if(timer && args[1]?.type==='Literal'&&typeof args[1].value==='number' &&
      args[1].value>=0 && args[1].value<=16) return 'short-interval';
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
    const node=stack.pop();
    visited++;
    const code=shape(node);
    if(code){
      count++;
      if(findings.length<cap)findings.push({code,line:node.loc.start.line,column:node.loc.start.column+1});
    }
    // Traverse only Acorn AST nodes, in source order, without recursion.
    for(const key of Object.keys(node).reverse()){
      const value=node[key];
      if(Array.isArray(value)){
        for(let i=value.length-1;i>=0;i--)if(typeof value[i]?.type==='string')stack.push(value[i]);
      } else if(typeof value?.type==='string')stack.push(value);
    }
  }
  return {findings,count,truncated:stack.length>0};
}
