'use strict';
const assert=require('node:assert/strict');
function timing(b){
 assert.equal(b.subarray(0,6).toString('ascii'),'GIF89a');
 let i=13,delay=0,frames=0;const delays=[];
 if(b[10]&128)i+=3*(1<<((b[10]&7)+1));
 const skip=()=>{while(i<b.length&&b[i])i+=1+b[i];assert.ok(i<b.length);i++;};
 while(i<b.length){
  const type=b[i++];
  if(type===0x3b){assert.equal(i,b.length);return {frames,delays,durationMs:10*delays.reduce((a,d)=>a+d,0)};}
  if(type===0x21){if(b[i++]===0xf9)delay=b.readUInt16LE(i+2);skip();}
  else if(type===0x2c){const flags=b[i+8];i+=9;if(flags&128)i+=3*(1<<((flags&7)+1));i++;skip();delays.push(delay);frames++;delay=0;}
  else throw Error('Invalid GIF block '+type);
 }
 throw Error('Missing GIF trailer');
}
module.exports={timing};
