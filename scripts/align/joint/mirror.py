"""Is a stain stored mirrored, or with its strips in reverse order across the slab? Every stain of a slab against its best partner: as stored, mirrored across or
along the strips, and with the strips' order reversed while each strip stays as it is. Agreement of border directions after a search over shifts."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *; sys.path[:0]=[B+'wt-follow/src',B+'wt-follow/scripts']; import illumination_eval as EV
J=json.load(open(B+'joint/transforms_full.json'))['sections']
def flat(s,st,ses,rev=False):
    """middle of the slab without face finding: brightest part over depth, strips laid out by their positions; rev: positions across dealt out in reverse"""
    L=EV.load(B+'data/evalcache2','sub-MITU01',s,st,session=ses); L=sorted(L,key=lambda q:q['tr'][1]); ys=[q['tr'][1] for q in L]; pos=ys[::-1] if rev else ys; sp=np.array(L[0]['scale'],float); y0=min(ys); x0=min(q['tr'][2] for q in L); H=int((max(ys)-y0)/sp[1]+L[0]['vol'].shape[1])+2; W=max(int((q['tr'][2]-x0)/sp[2]+q['vol'].shape[2]) for q in L)+2; S=np.zeros((H,W),np.float32); N=np.zeros((H,W),np.float32)
    for q,y in zip(L,pos): v=ndi.uniform_filter1d(q['vol'].astype(np.float32),5,axis=0).max(0); a=int(round((y-y0)/sp[1])); b=int(round((q['tr'][2]-x0)/sp[2])); h,w=v.shape; r=np.minimum(np.arange(h),np.arange(h)[::-1])[:,None]+1.; S[a:a+h,b:b+w]+=v*r; N[a:a+h,b:b+w]+=r
    im=S/np.maximum(N,1e-6); im=ndi.zoom(im,(sp[1]/360,sp[2]/360),order=1); bg=np.percentile(im,5); hi=np.percentile(im,97); l=np.log(np.maximum(im-bg,.03*(hi-bg))); m=ndi.binary_opening(ndi.gaussian_filter(im-bg,1.5)>.15*(hi-bg),iterations=2); return l,m
def agree(a,ma,b,mb):
    """global shift by correlation of the border maps, then local agreement within 3 mm"""
    H,W=max(a.shape[0],b.shape[0])+60,max(a.shape[1],b.shape[1])+60; pad=lambda q:np.pad(q,((0,H-q.shape[0]),(0,W-q.shape[1]))); a,ma,b,mb=pad(a),pad(ma),pad(b),pad(mb); E,F=edges(a,ma),edges(b,mb); c=sum(np.fft.irfft2(np.conj(np.fft.rfft2(x))*np.fft.rfft2(y),(H,W)) for x,y in zip(E,F)); R=45; w=np.full_like(c,-np.inf); ix=np.r_[0:R,-R:0]; w[np.ix_(ix,ix)]=c[np.ix_(ix,ix)]; i,j=np.unravel_index(w.argmax(),w.shape); F=np.roll(F,(-i,-j),(1,2)); G=ndi.binary_dilation(ma,iterations=3); return float(match(E,F,G,2.9)[1][ma[::4,::4]].mean())
def one(s):
    ses=J[s]['slab']['session']; T={os.path.basename(f).split('_')[3]:os.path.basename(f).split('_')[1][4:] for f in glob.glob(B+f'data/evalcache2/sub-MITU01_ses-*_{s}_*_1_L5.npz')}; I={}
    for st in ('NN','YO','LEC'):
        if st in T:
            try: I[st]=(flat(s,st,ses if os.path.exists(B+f'data/evalcache2/sub-MITU01_ses-{ses}_{s}_{st}_1_L5.npz') else T[st]),flat(s,st,ses if os.path.exists(B+f'data/evalcache2/sub-MITU01_ses-{ses}_{s}_{st}_1_L5.npz') else T[st],True))
            except (SystemExit,ValueError,IndexError) as e: pass
    o={}
    for a,b in (('NN','YO'),('NN','LEC'),('YO','LEC')):
        if a in I and b in I:
            A,_=I[a]; (Bi,mb),(Br,mr)=I[b]; r=dict(stored=agree(*A,Bi,mb),mirrored_across=agree(*A,Bi[::-1],mb[::-1]),mirrored_along=agree(*A,Bi[:,::-1],mb[:,::-1]),turned=agree(*A,Bi[::-1,::-1],mb[::-1,::-1]),strips_reversed=agree(*A,Br,mr),reversed_and_mirrored=agree(*A,Br[::-1],mr[::-1])); o[a+'-'+b]={k:round(v,3) for k,v in r.items()}
    return s,o
if __name__=='__main__':
    K=[s for s in sorted(J,key=int) if 'slab' in J[s]]; R={}
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for s,o in ex.map(one,K):
            R[s]=o
            for p,r in o.items(): b=max(r,key=r.get); print(s,p,'best',b,r[b],'stored',r['stored'],'' if b=='stored' else '<<< '+str(r),flush=True)
    json.dump(R,open(B+'r250/mirror.json','w'))
