/* Weighted median-cut palette + cached nearest-color mapping for GIF frames. */
export function quantizeFrame(rgba, maxColors = 256) {
  if (!(rgba instanceof Uint8ClampedArray) && !(rgba instanceof Uint8Array)) throw new Error('RGBA byte array required');
  maxColors = Math.min(256, Math.max(2, maxColors|0));
  const bins = new Uint32Array(32768);
  const sumR = new Uint32Array(32768), sumG = new Uint32Array(32768), sumB = new Uint32Array(32768);
  for (let i=0;i<rgba.length;i+=4) {
    const r=rgba[i],g=rgba[i+1],b=rgba[i+2];
    const key=((r>>3)<<10)|((g>>3)<<5)|(b>>3);
    bins[key]++; sumR[key]+=r; sumG[key]+=g; sumB[key]+=b;
  }
  const keys=[];for(let k=0;k<bins.length;k++)if(bins[k])keys.push(k);
  if (!keys.length) return [[0,0,0]];
  const boxes=[makeBox(keys,bins)];
  while(boxes.length<maxColors){
    let pick=-1,score=-1;
    for(let i=0;i<boxes.length;i++){const b=boxes[i];if(b.keys.length<2)continue;const s=b.count*Math.max(b.r1-b.r0,b.g1-b.g0,b.b1-b.b0);if(s>score){score=s;pick=i;}}
    if(pick<0)break;
    const box=boxes.splice(pick,1)[0]; const channel=longest(box);
    box.keys.sort((a,b)=>channelValue(a,channel)-channelValue(b,channel));
    const half=box.count/2;let acc=0,split=1;
    for(let i=0;i<box.keys.length-1;i++){acc+=bins[box.keys[i]];if(acc>=half){split=i+1;break;}}
    boxes.push(makeBox(box.keys.slice(0,split),bins),makeBox(box.keys.slice(split),bins));
  }
  return boxes.map((box)=>{
    let n=0,r=0,g=0,b=0;for(const k of box.keys){const c=bins[k];n+=c;r+=sumR[k];g+=sumG[k];b+=sumB[k];}
    return [Math.round(r/n),Math.round(g/n),Math.round(b/n)];
  });
}
function channelValue(k,c){return c===0?((k>>10)&31):c===1?((k>>5)&31):(k&31);}
function makeBox(keys,bins){let r0=31,g0=31,b0=31,r1=0,g1=0,b1=0,count=0;for(const k of keys){const r=(k>>10)&31,g=(k>>5)&31,b=k&31;r0=Math.min(r0,r);g0=Math.min(g0,g);b0=Math.min(b0,b);r1=Math.max(r1,r);g1=Math.max(g1,g);b1=Math.max(b1,b);count+=bins[k];}return{keys,r0,g0,b0,r1,g1,b1,count};}
function longest(b){const rr=b.r1-b.r0,gg=b.g1-b.g0,bb=b.b1-b.b0;return rr>=gg&&rr>=bb?0:gg>=bb?1:2;}

// Coarse bins bound cache memory, but only an exact RGB hit can reuse an index.
// Otherwise output depends on which near-color happened to appear first.
export function applyPalette(rgba,palette){
  const out=new Uint8Array(rgba.length/4),cache=new Int16Array(32768);cache.fill(-1);
  const cachedColors=new Uint32Array(cache.length);
  for(let p=0,i=0;p<rgba.length;p+=4,i++){
    const r=rgba[p],g=rgba[p+1],b=rgba[p+2],key=((r>>3)<<10)|((g>>3)<<5)|(b>>3);let idx=cache[key];
    const color=(r<<16)|(g<<8)|b;
    if(idx<0||cachedColors[key]!==color){let best=0,dist=Infinity;for(let j=0;j<palette.length;j++){const c=palette[j],dr=r-c[0],dg=g-c[1],db=b-c[2];const d=dr*dr*2+dg*dg*3+db*db;if(d<dist){dist=d;best=j;if(!d)break;}}idx=best;cache[key]=idx;cachedColors[key]=color;}
    out[i]=idx;
  }
  return out;
}

// Stable ordered dithering for GIF/video frames. Unlike temporal/noise dithering,
// this 8x8 Bayer pattern is deterministic for a given pixel coordinate, which
// greatly reduces frame-to-frame shimmer while preserving gradients.
const BAYER8 = new Int8Array([
   0,32, 8,40, 2,34,10,42,
  48,16,56,24,50,18,58,26,
  12,44, 4,36,14,46, 6,38,
  60,28,52,20,62,30,54,22,
   3,35,11,43, 1,33, 9,41,
  51,19,59,27,49,17,57,25,
  15,47, 7,39,13,45, 5,37,
  63,31,55,23,61,29,53,21
]);

// Exact nearest colour for large palettes. This is an index over the same
// palette, not another quantizer. Keep the lowest original index on ties,
// including ties across a split plane.
function ditherPaletteIndex(palette) {
  if (!Array.isArray(palette) || palette.length < 48 || palette.length > 256) return null;
  for (const c of palette) {
    if (!c || ![c[0],c[1],c[2]].every(v=>Number.isInteger(v)&&v>=0&&v<=255)) return null;
  }
  const colors=new Uint8Array(palette.length*3);
  const candidates=[], seen=new Set();
  palette.forEach((c,i)=>{
    const r=c[0],g=c[1],b=c[2],i3=i*3;
    colors[i3]=r; colors[i3+1]=g; colors[i3+2]=b;
    const rgb=(r<<16)|(g<<8)|b;
    if(!seen.has(rgb)){seen.add(rgb);candidates.push(i);}
  });
  if(candidates.length<48)return null;
  const order=new Int16Array(candidates.length);
  const axisAt=new Uint8Array(candidates.length);
  const boundsAt=new Uint8Array(candidates.length*6);
  const weights=[2,4,1];
  function build(points,start) {
    if(!points.length)return;
    const lo=[255,255,255],hi=[0,0,0];
    for(const point of points)for(let c=0;c<3;c++){
      const value=colors[point*3+c];
      if(value<lo[c])lo[c]=value;
      if(value>hi[c])hi[c]=value;
    }
    let axis=0,span=-1;
    for(let c=0;c<3;c++){
      const reach=hi[c]-lo[c],weighted=reach*reach*weights[c];
      if(weighted>span){axis=c;span=weighted;}
    }
    points.sort((a,b)=>colors[a*3+axis]-colors[b*3+axis]||a-b);
    const mid=points.length>>1, pivot=start+mid;
    order[pivot]=points[mid];
    axisAt[pivot]=axis;
    const j=pivot*6;
    for(let c=0;c<3;c++){boundsAt[j+c]=lo[c];boundsAt[j+3+c]=hi[c];}
    build(points.slice(0,mid),start);
    build(points.slice(mid+1),pivot+1);
  }
  build(candidates,0);

  let r=0,g=0,b=0,best=0,dist=Infinity;
  // This is a lower bound on every candidate in the farther subtree.
  // Inclusive comparison preserves the earliest palette index on ties.
  function mayContain(lo,hi) {
    if(lo>=hi)return false;
    const j=((lo+hi)>>1)*6, edges=boundsAt;
    const a=r<edges[j]?edges[j]-r:r>edges[j+3]?r-edges[j+3]:0;
    const c=g<edges[j+1]?edges[j+1]-g:g>edges[j+4]?g-edges[j+4]:0;
    const e=b<edges[j+2]?edges[j+2]-b:b>edges[j+5]?b-edges[j+5]:0;
    return 2*a*a+4*c*c+e*e<=dist;
  }
  function visit(lo,hi) {
    if(lo>=hi)return;
    const mid=(lo+hi)>>1, i=order[mid], offset=i*3;
    const dr=r-colors[offset],dg=g-colors[offset+1],db=b-colors[offset+2];
    const d=dr*dr*2+dg*dg*4+db*db;
    if(d<dist||(d===dist&&i<best)){dist=d;best=i;}
    // Identical palette colors already have a single, lowest-index node.
    if(dist===0)return;
    const axis=axisAt[mid],delta=axis===0?dr:axis===1?dg:db;
    if(delta<=0){
      visit(lo,mid);
      if(dist!==0&&delta*delta*weights[axis]<=dist&&mayContain(mid+1,hi))visit(mid+1,hi);
    }else{
      visit(mid+1,hi);
      if(dist!==0&&delta*delta*weights[axis]<=dist&&mayContain(lo,mid))visit(lo,mid);
    }
  }
  return (red,green,blue)=>{
    r=red;g=green;b=blue;best=0;dist=Infinity;
    visit(0,order.length);
    return best;
  };
}

// One amplitude table (16 KiB) preserves the old round-and-clip for each byte.
let lastDitherAmplitude = NaN, lastDitherBytes = null;
function ditherBytes(amplitude) {
  if(lastDitherAmplitude===amplitude)return lastDitherBytes;
  const table=new Uint8Array(64*256);
  for(let i=0;i<64;i++){
    const delta=(BAYER8[i]-31.5)/31.5*amplitude;
    for(let byte=0;byte<256;byte++)
      table[i*256+byte]=Math.max(0,Math.min(255,Math.round(byte+delta)));
  }
  lastDitherAmplitude=amplitude;
  lastDitherBytes=table;
  return table;
}

export function gifDitherByteTable(amount) {
  return ditherBytes(Math.max(0, Math.min(18, Number(amount) || 0)));
}

export function applyPaletteDither(rgba, palette, width, amount = 6) {
  if (!Number.isFinite(width) || width <= 0) return applyPalette(rgba, palette);
  const out = new Uint8Array(rgba.length / 4);
  const cache = new Int16Array(65536);
  cache.fill(-1);
  const cachedColors = new Uint32Array(cache.length);
  const amp = Math.max(0, Math.min(18, Number(amount) || 0));
  const nearest = out.length>=32768 ? ditherPaletteIndex(palette) : null;
  const lookup=Number.isSafeInteger(width)&&rgba.length%4===0&&
    (rgba instanceof Uint8Array||rgba instanceof Uint8ClampedArray)?ditherBytes(amp):null;
  let x=0,y=0;
  for (let p = 0, i = 0; p < rgba.length; p += 4, i++) {
    let r,g,b;
    if(lookup){
      const phase=((y&7)*8+(x&7))*256;
      r=lookup[phase+rgba[p]];
      g=lookup[phase+rgba[p+1]];
      b=lookup[phase+rgba[p+2]];
      if(++x===width){x=0;y++;}
    }else{
      const px=i%width,py=(i/width)|0;
      const delta=(BAYER8[(py&7)*8+(px&7)]-31.5)/31.5*amp;
      r=Math.max(0,Math.min(255,Math.round(rgba[p]+delta)));
      g=Math.max(0,Math.min(255,Math.round(rgba[p+1]+delta)));
      b=Math.max(0,Math.min(255,Math.round(rgba[p+2]+delta)));
    }
    const key = ((r >> 3) << 11) | ((g >> 2) << 5) | (b >> 3);
    let idx = cache[key];
    const color = (r << 16) | (g << 8) | b;
    if (idx < 0 || cachedColors[key] !== color) {
      let best = 0, dist = Infinity;
      if(nearest)best=nearest(r,g,b);
      else for (let j = 0; j < palette.length; j++) {
        const c = palette[j], dr = r - c[0], dg = g - c[1], db = b - c[2];
        // Perceptual-ish RGB weighting. Green error is most visible, then red.
        const d = dr * dr * 2 + dg * dg * 4 + db * db;
        if (d < dist) { dist = d; best = j; if (!d) break; }
      }
      idx = best;
      cache[key] = idx;
      cachedColors[key] = color;
    }
    out[i] = idx;
  }
  return out;
}
