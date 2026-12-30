#!/usr/bin/env python3
"""How far does each strip of DANDI:000108 lie from where the archive puts it, against its neighbor? (issue #295, docs/models/STRIPS.md)

For every pair of overlapping strips: 3-D phase correlation of band-passed log values.
1. Coarse: level 3, the whole overlap, search up to 1.5 mm along x and 1.2 mm in depth.
2. Fine: blocks of about 0.7 x 0.7 x 1 mm at level 1, at places with structure in both strips, chosen without looking at the match.
Each block gives `d` (um, z y x) to add to the stated place of the lower strip, and the fine detail per row of both strips.
Donor SChmi53 and samples 155 to 157 of MITU01 are held out and never opened.

    python3 scripts/seams/measure.py packages/app/site/assets.json <out> <part> <of>    one JSON line per pair in <out>/part<part>.jsonl
"""
import collections, concurrent.futures as cf, json, os, re, sys, threading, time, zlib
import numpy as np, requests
sys.path.insert(0,os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","..","src"))
from allineate import strip_meta
from numcodecs import Blosc
from scipy import fft, ndimage as ndi
HELD = re.compile(r'SChmi53|MITU01/15[567](R\d+)?$')
S3 = 'https://dandiarchive.s3.amazonaws.com/zarr/'
B=Blosc(); T=threading.local(); POOL=cf.ThreadPoolExecutor(32)
def get(url):
    s=getattr(T,'s',None)
    if s is None: s=T.s=requests.Session()
    for k in range(6):
        try:
            r=s.get(url,timeout=60)
            if r.status_code==404 or (r.status_code==403 and k>=1): return None
            if r.ok: return r.content
        except requests.RequestException: pass
        time.sleep(.4*2**k)
    raise IOError(url)
def box(st,l,lo,hi):
    """[lo,hi) in voxels of level l, zero outside"""
    sh=[(n+2**l-1)//2**l for n in st['sh']]; lo=np.array(lo,int); hi=np.array(hi,int); out=np.zeros(hi-lo,'u2'); c=128
    a=np.maximum(lo,0)//c; b=(np.minimum(hi,sh)-1)//c
    if st.get('v3'):                                                            # many chunks in one file: zarr reads the parts under the box
        s=np.maximum(lo,0); e=np.minimum(hi,sh)
        if (e>s).all(): out[tuple(slice(*q) for q in zip(s-lo,e-lo))]=array3(st['zarr'],l)[(0,0,*(slice(*q) for q in zip(s,e)))]
        return out
    def one(i):
        r=get(f"{S3}{st['zarr']}/{l}/0/0/{i[0]}/{i[1]}/{i[2]}"); return i,None if r is None else np.frombuffer(B.decode(r),'<u2').reshape(c,c,c)
    I=[(z,y,x) for z in range(a[0],b[0]+1) for y in range(a[1],b[1]+1) for x in range(a[2],b[2]+1)]
    for i,v in POOL.map(one,I):
        if v is None: continue
        o=np.array(i)*c; s=np.maximum(lo,o); e=np.minimum(np.minimum(hi,o+c),sh)
        if (e>s).all(): out[tuple(slice(*q) for q in zip(s-lo,e-lo))]=v[tuple(slice(*q) for q in zip(s-o,e-o))]
    return out
def array3(ident,l):
    """a level of a strip in Zarr v3"""
    import zarr
    return zarr.open_array(zarr.storage.FsspecStore.from_url(f'{S3}{ident}/{l}',read_only=True),mode='r')
def strip(r):
    """stated geometry of a strip, or None when the archive gives none"""
    f={}
    def js(p):
        b=get(f"{S3}{r['zarr']}/{p}"); f[p]=b is not None; return json.loads(b) if b else None
    q=strip_meta.read(js)
    if q is None or q[0].stated is None: return None
    m,sh=q
    return dict(sub=r['sub'],ses=r['session'],sample=r['sample'],stain=r['stain'],chunk=r['chunk'],zarr=r['zarr'],sh=sh,sc=list(m.stated.scale),tr=list(m.stated.translation),v3=not f['.zattrs'])
def pairs(strips):
    """neighbors by stated y: (upper strip a, lower strip b, stated offset of b in voxels of level 0)"""
    v=sorted(strips,key=lambda s:s['tr'][1]); out=[]
    for a,b in zip(v,v[1:]):
        if a['sc']!=b['sc'] or a['sc'][0]==1: continue
        o=(np.array(b['tr'])-np.array(a['tr']))/np.array(a['sc'])
        if 1500<o[1]<2030 and abs(o[0])<700 and abs(o[2])<4000: out.append((a,b,o))
    return out
def bp(v,s0,s1):
    m=v>0; u=np.log(np.maximum(v,1).astype('f4'));
    if not m.all():
        if not m.any(): return np.zeros(v.shape,'f4')
        u=np.where(m,u,u[m].mean())
    h=ndi.gaussian_filter(u,s0)-ndi.gaussian_filter(u,s1); return np.where(m,h,0).astype('f4')
def win(sh,ax=(0,2)):
    w=np.ones(sh,'f4')
    for i in ax: q=np.hanning(sh[i]+2)[1:-1]; w=w*q.reshape([-1 if j==i else 1 for j in range(3)]).astype('f4')
    return w
def xspec(a,b,sh): # phase correlation, spectrum damped where it holds nothing but noise
    A=fft.rfftn(a,sh,workers=4); Bq=fft.rfftn(b,sh,workers=4); R=A*np.conj(Bq); m=np.abs(R); return R/(m+.05*m.mean()+1e-12)
def peak(c,rng):
    """best lag within +-rng, sub-voxel by a parabola, and how far it stands out"""
    q=fft.fftshift(c); mid=np.array(q.shape)//2; sl=tuple(slice(m-r,m+r+1) for m,r in zip(mid,rng)); w=q[sl]; i=np.array(np.unravel_index(w.argmax(),w.shape)); p=w[tuple(i)]; d=(i-np.array(rng)).astype(float)
    for a in range(3):
        if 0<i[a]<w.shape[a]-1:
            j=i.copy(); j[a]-=1; l=w[tuple(j)]; j[a]+=2; r=w[tuple(j)]; k=l-2*p+r; d[a]+=.5*(l-r)/k if k<0 else 0
    return d,float((p-w.mean())/w.std())
def ncc(a,b): a=a-a.mean(); b=b-b.mean(); s=float(np.sqrt((a*a).sum()*(b*b).sum())); return float((a*b).sum()/s) if s>0 else 0.
def coarse(a,b,o,l=3):
    f=2**l; oi=np.round(o/f).astype(int); n=a['sh'][1]//f-oi[1]; nz=a['sh'][0]//f; nx=min(a['sh'][2],b['sh'][2]+int(o[2]))//f
    A=box(a,l,(0,oi[1],0),(nz,oi[1]+n,nx)); Bv=box(b,l,(-oi[0],0,-oi[2]),(nz-oi[0],n,nx-oi[2])); s=(.6,.6,.6); hA,hB=[bp(q,.7,2.5) for q in (A,Bv)]
    S=256; sh=(384,fft.next_fast_len(2*n),384); acc=0; w=win((nz,n,S))
    for x in range(0,max(nx-S,1),S//2):
        p,q=hA[:,:,x:x+S],hB[:,:,x:x+S]
        if p.shape[2]<S or p.std()<.01 or q.std()<.01: continue
        acc=acc+xspec(p*w,q*w,sh)*min(p.std(),q.std())
    if np.isscalar(acc): return None
    d,sn=peak(fft.irfftn(acc,sh),(60,8,75)); return dict(d=(d+oi-o/f)*f,snr=sn,oi=oi,n=n,A=A,B=Bv,hA=hA,hB=hB)
def places(c,rng,k,bz=32,bx=48):
    """blocks at level 3 with structure in both strips, spread over both halves in depth and over x"""
    n=c['hA'].shape[1]; e=lambda h: np.sqrt(ndi.uniform_filter((h**2).mean(1),(bz,bx),mode='constant')); v=np.minimum(e(c['hA']),e(c['hB'])); f=np.minimum(*[ndi.uniform_filter((q>0).mean(1),(bz,bx),mode='constant') for q in (c['A'],c['B'])]); v=np.where(f>.95,v,0)[bz//2:-bz//2:8,bx//2:-bx//2:12]
    if not v.size or v.max()<=0: return []
    # blocks in the upper half of what the seam has to offer, drawn at random
    I=np.argwhere(v>max(.35*np.percentile(v,99),.02)); I=I[rng.permutation(len(I))]; out=[]
    for i in I:
        if all(abs(i-j)[0]*8>=bz or abs(i-j)[1]*12>=bx for j in out): out.append(i)
        if len(out)>=k: break
    return [(int(i[0]*8),int(i[1]*12)) for i in out]
def fine(a,b,o,d0,z3,x3,l=1):
    f=2**l; q=2**(3-l); osh=o+d0; oi=np.round(osh/f).astype(int); y1=a['sh'][1]//f; n=min(y1-oi[1],y1); y0=oi[1]
    lo=np.array([z3*q,y0,x3*q]); hi=np.array([z3*q+32*q,y1,x3*q+48*q]); A=box(a,l,lo,hi); Bv=box(b,l,lo-oi,hi-oi)
    if (A>0).mean()<.9 or (Bv>0).mean()<.9: return None
    s=.9 if l==1 else 1.4; hA,hB=bp(A,s,3*s),bp(Bv,s,3*s); w=win(hA.shape); sh=[fft.next_fast_len(2*k) if i==1 else k for i,k in enumerate(hA.shape)]
    d,sn=peak(fft.irfftn(xspec(hA*w,hB*w,sh),sh),(16,6,16)); hs=ndi.shift(hB,d,order=1); m=8; my=int(np.ceil(abs(d[1])))+2; sl=(slice(m,-m),slice(my,-my),slice(m,-m)); c1=ncc(hA[sl],hs[sl])
    tot=(d+oi)*f-o # voxels of level 0, to add to the stated place
    # detail per row that both planes of a pair share (noise does not), for either strip
    sg=lambda h: np.maximum((h[:-1]*h[1:]).mean((0,2)),1e-9); fA,fB=[u-ndi.gaussian_filter(u,2) for u in (np.log1p(A.astype('f4')),np.log1p(Bv.astype('f4')))]
    r=dict(z=z3,x=x3,d=(tot*np.array(a['sc'])).tolist(),vox=tot.tolist(),snr=sn,cc=c1,rows=int(y0*f),ea=np.sqrt(sg(fA)).round(5).tolist(),eb=np.sqrt(sg(fB)).round(5).tolist(),ma=np.log1p(A).mean((0,2)).round(3).tolist(),mb=np.log1p(Bv).mean((0,2)).round(3).tolist())
    # as placed by the archive
    o0=np.round(o/f).astype(int); lo0=np.array([z3*q,max(y0,o0[1]),x3*q]); hi0=np.array([hi[0],y1,hi[2]]); B0=bp(box(b,l,lo0-o0,hi0-o0),s,3*s); A0=hA[:,lo0[1]-y0:]; r['cc0']=ncc(A0[8:-8,2:-2,8:-8],B0[8:-8,2:-2,8:-8])
    return r
def seam(a,b,o,seed,k=8,l=1):
    rng=np.random.default_rng(seed); t=time.time(); c=coarse(a,b,o); R=dict(sub=a['sub'],ses=a['ses'],sample=a['sample'],stain=a['stain'],a=a['chunk'],b=b['chunk'],za=a['zarr'],zb=b['zarr'],o=o.tolist(),sc=a['sc'],nx=a['sh'][2],blocks=[])
    if c is None: R['why']='empty'; return R
    R['coarse']=(c['d']*np.array(a['sc'])).tolist(); R['csnr']=c['snr']
    for z,x in places(c,rng,k):
        r=fine(a,b,o,c['d'],z,x,l)
        if r: R['blocks'].append(r)
    R['t']=time.time()-t; return R
def main(assets,out,i,n):
    G=collections.defaultdict(list)
    for r in json.load(open(assets)):
        if not HELD.search(f"{r['sub']}/{r['sample']}"): G['/'.join((r['sub'],r['session'],r['sample'],r['stain']))].append(r)
    os.makedirs(out,exist_ok=True); name=f'{out}/part{i}.jsonl'; done=set()
    if os.path.exists(name): done={(r['za'],r['zb']) for r in map(json.loads,open(name))}
    with open(name,'a') as f:
        for k in sorted(G)[i::n]:
            for j,(a,b,o) in enumerate(pairs([s for s in map(strip,G[k]) if s])):
                if (a['zarr'],b['zarr']) in done: continue
                f.write(json.dumps(seam(a,b,o,seed=zlib.crc32(f'{k}{j}'.encode())))+'\n'); f.flush()
if __name__=='__main__': main(sys.argv[1],sys.argv[2],int(sys.argv[3]),int(sys.argv[4]))
