"""Independent authored-fMP4 to classic-MP4 test clock; no ffprobe rounding."""
from pathlib import Path
from fractions import Fraction
import struct
def boxes(buf,lo=0,hi=None):
    hi=len(buf) if hi is None else hi
    while lo<hi:
        assert hi-lo>=8
        n,typ=struct.unpack_from('>I4s',buf,lo)
        offset=lo+8
        if n==1:
            n=struct.unpack_from('>Q',buf,lo+8)[0]
            offset+=8
        if n==0:n=hi-lo
        assert offset-lo<=n<=hi-lo,(typ,lo,n,hi)
        yield typ,offset,lo+n
        lo+=n
def select(buf,parent,typ,required=True):
    got=[(a,b) for t,a,b in boxes(buf,*parent) if t==typ]
    assert len(got)<=1 and (got or not required),typ
    return next(iter(got),None)
def u32(buf,p):return struct.unpack_from('>I',buf,p)[0]
def table(buf,span,width,fmt):
    if span is None:return []
    a,b=span
    count=u32(buf,a+4)
    start=a+8
    assert start + width*count == b,(a,b,count,width)
    return list(struct.iter_unpack(fmt,buf[start:b]))
def mp4_timing(file):
    b=Path(file).read_bytes()
    movie=select(b,(0,len(b)),b'moov')
    m,_=select(b,movie,b'mvhd')
    movie_scale=u32(b,m+(20 if b[m] else 12))
    out={}
    for t,a,e in boxes(b,*movie):
        if t!=b'trak':continue
        track=(a,e)
        mdia=select(b,track,b'mdia')
        md,_=select(b,mdia,b'mdhd')
        role,_=select(b,mdia,b'hdlr')
        kind=b[role+8:role+12].decode()
        scale=u32(b,md+(20 if b[md] else 12))
        stbl=select(b,select(b,mdia,b'minf'),b'stbl')
        durations=table(b,select(b,stbl,b'stts'),8,'>II')
        cts=select(b,stbl,b'ctts',False)
        comps=table(b,cts,8,'>Ii' if cts and b[cts[0]] else '>II')
        edts=select(b,track,b'edts',False)
        edits=select(b,edts,b'elst') if edts else None
        raw_edits=table(b,edits,20,'>QqI') if edits and b[edits[0]] else table(b,edits,12,'>IiI')
        out[kind]={'scale':scale,'durations':durations,'comps':comps,'movieScale':movie_scale,'edits':raw_edits}
    return out

ROLES = {'vide':'video', 'soun':'audio'}

def presentation(scale, movie_scale, edits):
    gap = Fraction(0)
    skip = 0
    for i, (duration, time, rate) in enumerate(edits):
        assert rate == 65536
        if time == -1:
            assert i == 0 and len(edits) == 2
            gap = Fraction(duration, movie_scale)
        else:
            assert time >= 0 and i == len(edits)-1
            skip = time
    return gap - Fraction(skip, scale)

def fragment_rows(work, role, info):
    result = []
    for name in (work/f'{role}.m3u8').read_text(encoding='ascii').splitlines():
        if not name or name.startswith('#'):
            continue
        b = (work/name).read_bytes()
        traf = select(b, select(b,(0,len(b)),b'moof'), b'traf')
        tfhd,_ = select(b,traf,b'tfhd')
        tfdt,end = select(b,traf,b'tfdt')
        trun,limit = select(b,traf,b'trun')
        dts = int.from_bytes(b[tfdt+4:end], 'big')
        flags = u32(b,tfhd) & 0xffffff
        default = u32(b,tfhd+8+8*bool(flags&1)+4*bool(flags&2)) if flags&8 else None
        opts = u32(b,trun) & 0xffffff
        pos = trun+8+4*bool(opts&1)+4*bool(opts&4)
        for _ in range(u32(b,trun+4)):
            duration = u32(b,pos) if opts&0x100 else default
            assert duration
            pos += 4*(opts&0x700).bit_count()
            offset = int.from_bytes(b[pos:pos+4], 'big', signed=b[trun]==1) if opts&0x800 else 0
            pos += 4*bool(opts&0x800)
            scale=info['scale']
            shift=presentation(scale,info['movieScale'],info['edits'])
            result.append((Fraction(dts,scale)+shift,Fraction(dts+offset,scale)+shift,Fraction(duration,scale)))
            dts += duration
        assert pos==limit
    assert result
    return result

def classic_rows(info):
    lengths=[duration for n,duration in info['durations'] for _ in range(n)]
    compositions=[delta for n,delta in info['comps'] for _ in range(n)] if info['comps'] else [0]*len(lengths)
    assert lengths and len(lengths)==len(compositions)
    scale=info['scale']
    shift=presentation(scale,info['movieScale'],info['edits'])
    dts=0
    rows=[]
    for length,delta in zip(lengths,compositions):
        rows.append((Fraction(dts,scale)+shift,Fraction(dts+delta,scale)+shift,Fraction(length,scale)))
        dts+=length
    return rows

def verify_timeline(work, saved):
    import re
    output=mp4_timing(work/saved)
    assert set(output)==set(ROLES)
    originals={}
    for key,role in ROLES.items():
        manifest=(work/f'{role}.m3u8').read_text(encoding='ascii')
        init=re.search(r'#EXT-X-MAP:URI="(init-stream[0-9]+\.m4s)"',manifest)[1]
        info=mp4_timing(work/init)[key]
        originals[key]=fragment_rows(work,role,info)
    earliest={k:min(pts for _,pts,_ in rows) for k,rows in originals.items()}
    origin=min(earliest.values())
    for key in ROLES:
        movie_rows=classic_rows(output[key])
        expected=[]
        for dts,pts,duration in originals[key]:
            clock=output[key]['scale']
            relative_ticks=(earliest[key]-origin)*clock
            first=Fraction((2*relative_ticks.numerator+relative_ticks.denominator)//(2*relative_ticks.denominator),clock)
            expected.append((first+dts-earliest[key],first+pts-earliest[key],duration))
        assert len(movie_rows)==len(expected),(key,len(movie_rows),len(expected))
        for i,(wanted,actual) in enumerate(zip(expected,movie_rows)):
            assert wanted==actual,(key,i,wanted,actual)

def reject_altered_timing(work, saved):
    """Prove the independent oracle rejects a one-tick mutation, even if encoded payloads are unchanged."""
    import tempfile
    data=bytearray((work/saved).read_bytes())
    movie=select(data,(0,len(data)),b'moov')
    changes={}
    for typ,a,b in boxes(data,*movie):
        if typ!=b'trak':
            continue
        mdia=select(data,(a,b),b'mdia')
        h,_=select(data,mdia,b'hdlr')
        if bytes(data[h+8:h+12])==b'vide':
            edts=select(data,(a,b),b'edts')
            edit,_=select(data,edts,b'elst')
            assert data[edit]==0 and u32(data,edit+4)==2
            changes['edit']=edit+8
        else:
            table=select(data,select(data,mdia,b'minf'),b'stbl')
            _,end=select(data,table,b'stts')
            changes['duration']=end-4
    assert set(changes)=={'edit','duration'}
    with tempfile.TemporaryDirectory(prefix='clock-negative-',dir=work) as temporary:
        for kind,pos in changes.items():
            damaged=bytearray(data)
            struct.pack_into('>I',damaged,pos,u32(data,pos)+1)
            candidate=Path(temporary)/f'{kind}.mp4'
            candidate.write_bytes(damaged)
            try:
                verify_timeline(work,candidate)
            except AssertionError as err:
                assert isinstance(err.args[0],tuple) and err.args[0][0] in ROLES, err
            else:
                raise AssertionError(f'source oracle missed one-tick {kind} difference')
