const assert=require('node:assert/strict');
const test=require('node:test');
test('Workshop accepts only readable literal accent colors',async()=>{
  const {DEFAULT_ACCENT,checkedAccent}=await import('../src/workshop/appearance.mjs');
  for(const color of [DEFAULT_ACCENT,'#A9D2FF','#F3C97E','#E4EBF2'])assert.equal(checkedAccent(color),color.toLowerCase());
  for(const color of ['#000000','#29110c','#444444'])assert.throws(()=>checkedAccent(color),/lighter accent/);
  for(const input of ['#fff','#ffffffff','var(--accent)','red','url(x)','#FFFFFF;',' #ffffff',null])
    assert.throws(()=>checkedAccent(input),/six hex digits/);
});
