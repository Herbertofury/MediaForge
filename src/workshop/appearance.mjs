// Only literal solid sRGB colors; never accept arbitrary CSS values.
export const ACCENT_KEY='mediaforge.workshop.accent.v1';
export const DEFAULT_ACCENT='#ffa78f';
const relative=(index)=>{
  const component=index/255;
  return component<=0.04045?component/12.92:((component+0.055)/1.055)**2.4;
};
const luminance=hex=>[1,3,5].reduce((sum,offset,i)=>
  sum+[.2126,.7152,.0722][i]*relative(parseInt(hex.slice(offset,offset+2),16)),0);
const darkestText='#29110c', darkestAccentSurface='#26140f';
export function checkedAccent(input){
  if(typeof input!=='string'||!/^#[a-f0-9]{6}$/i.test(input))
    throw Error('Use six hex digits, for example #A9D2FF.');
  const color=input.toLowerCase();
  const weakest=(luminance(color)+.05)/(Math.max(luminance(darkestText),luminance(darkestAccentSurface))+.05);
  if(weakest<4.5) throw Error('Pick a lighter accent so text and controls stay readable.');
  return color;
}
