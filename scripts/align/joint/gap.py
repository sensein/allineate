"""Distances from border slopes of the MRI, calibrated inside slabs. d(face -> face) = c * v_MRI + smooth; the same coefficient per mm is measured
between two sheets of one slab, whose distance is known. gap = c(between slabs) / c per mm (inside)."""
from pairs import *; import zflow as ZF
os.environ.setdefault('TRANSFORMS',B+'data/transforms_all.json'); SE=ZF.ST.Sections.load(B+'data/transforms_all.json'); IA=np.linalg.inv(ZF.AFF); mv=ZF.vol()
def vmri(s,ab,m):
    """slope of the MRI's borders (mm per mm along +m) at the place that slab s shows, on the block grid"""
    M=np.array(REC[s]['mri']['matrix']); Q=np.array(REC[s]['slab']['matrix']); st=2; a,b=ab[0][::st,::st],ab[1][::st,::st]; Mb=(E@M)[:2]; x=np.stack([a-Mb[0,2],b-Mb[1,2]],-1)@np.linalg.inv(Mb[:,:2]).T; u=x@Q[:,:2].T+Q[:,2]; r=SE.mri[s].forward(SE.slab[s].inverse(u)); r=np.stack([ndi.zoom(r[...,k],st,order=1) for k in range(3)],-1); H,W=a.shape[0]*st,a.shape[1]*st
    r=r[:ab[0].shape[0],:ab[0].shape[1]]; pad=[(0,ab[0].shape[0]-r.shape[0]),(0,ab[0].shape[1]-r.shape[1]),(0,0)]; r=np.pad(r,pad,mode='edge'); i0=r@IA[:3,:3].T+IA[:3,3]; dv=IA[:3,:3]@E[2]; z=np.linspace(-.5,.5,7); lo=np.maximum(np.floor(i0.reshape(-1,3).min(0)).astype(int)-6,0); hi=np.ceil(i0.reshape(-1,3).max(0)).astype(int)+7; sub=np.asarray(mv[lo[0]:hi[0],lo[1]:hi[1],lo[2]:hi[2]]); st_=np.array([ndi.map_coordinates(sub,np.moveaxis(i0+q*dv-lo,-1,0),order=1,mode='nearest') for q in z]); mm=m&np.all([ZF.tissue(q) for q in st_[::3]],0)
    J=np.array([ndi.gaussian_filter(norm(np.log(np.maximum(q,1)),mm),.25/PX) for q in st_]); v,w=flow(J,z,ndi.binary_erosion(mm,iterations=5)); return v.astype(np.float32),w,mm
def reg(d,v,w,m,ab,order=3,nb=100):
    st=6; k=np.zeros_like(m); k[::st,::st]=True; k&=ndi.binary_erosion(m,iterations=5); k&=(w>np.percentile(w[k],30)); a,b=ab[0][k],ab[1][k]; ca,cb=a.mean(),b.mean(); u,t=(a-ca)/30,(b-cb)/30; w_=np.minimum(w[k],np.percentile(w[k],85)); w_=w_/w_.mean(); D=d[k]; Vv=np.clip(v[k],-2.5,2.5); Pm=np.stack([u**i*t**j for i in range(order+1) for j in range(order+1-i)],1); q=Pm.shape[1]; n=len(u); G=np.stack([np.ones(n),u,t],1); Z0=np.zeros((n,q)); X=np.r_[np.c_[Pm,Z0,Vv[:,:1]*G],np.c_[Z0,Pm,Vv[:,1:]*G]]; y=np.r_[D[:,0],D[:,1]]; W=np.r_[w_,w_]
    blk=np.floor(a/8).astype(int)*1000+np.floor(b/8).astype(int); ub,bi=np.unique(blk,return_inverse=True); bi=np.r_[bi,bi]
    def go(W):
        r=W.copy()
        for _ in range(5): c=np.linalg.solve((X*r[:,None]).T@X+1e-6*np.eye(X.shape[1]),(X*r[:,None]).T@y); e=y-X@c; s=1.48*np.median(abs(e))+1e-6; r=W*np.minimum(1,1.5*s/np.maximum(abs(e),1e-9))
        return c
    c=go(W); rng=np.random.default_rng(0); bs=np.array([go(W*np.bincount(rng.integers(0,len(ub),len(ub)),minlength=len(ub))[bi])[-3:] for _ in range(nb)]); return c[-3:],bs.std(0),c
def run(a):
    s,t=a; out=[]; ss=[s] if t is None else [s,t]; M=[np.array(REC[x]['mri']['matrix']) for x in ss]; Q=[np.array(REC[x]['slab']['matrix']) for x in ss]; ab=grid_of(M); F_=[files(x) for x in ss]; com=[k for k in('NN','YO','LEC') if all(k in f for f in F_)]
    try:
        SS=[{k:Sl(f[k],M[i],Q[i],ab) for k in com} for i,f in enumerate(F_)]; c=crop([x.m for D_ in SS for x in D_.values()],None); ab=[q[c] for q in ab]
        for D_ in SS:
            for x in D_.values(): x.I=x.I[(slice(None),*c)]; x.m=x.m[c]
        vm=[vmri(x,ab,np.any([y.m for y in D_.values()],0)) for x,D_ in zip(ss,SS)]
    except (ValueError,IndexError) as e: return [dict(s=s,t=t,err=str(e)[:90])]
    for k in com:
        if t is None: J=[(SS[0][k],i,SS[0][k],j,(j-i)/10*SP) for i,j in ((7,1),(6,2))]; J=[(A,i,C,j,abs(z)) for A,i,C,j,z in J]
        else: J=[(SS[0][k],1,SS[1][k],7,.2*SP*2),(SS[0][k],2,SS[1][k],6,.3*SP*2)]
        for A,i,C,j,z in J:
            try: d,cc,m=register(A.I[i],C.I[j],A.m,C.m); v,w=(vm[0][0],vm[0][1]) if t is None else ((vm[0][0]+vm[1][0])/2,np.minimum(vm[0][1],vm[1][1])); g_,se,c_=reg(d,v,w*np.clip(cc,0,1)**2,m&(w>0)&(cc>.3),ab); out.append(dict(s=s,t=t,stain=k,i=i,j=j,dist=z,g=g_.tolist(),se=se.tolist(),cc=float(np.median(cc[m]))))
            except (ValueError,np.linalg.LinAlgError,IndexError) as e: out.append(dict(s=s,t=t,stain=k,err=str(e)[:90]))
    return out
if __name__=='__main__':
    from concurrent.futures import ProcessPoolExecutor; ex=ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))); so=sorted(REC,key=int); K=[(s,None) for s in so]+[(a,b) for a,b in zip(so,so[1:]) if int(b)-int(a)<=2]
    if len(sys.argv)>1: K=[k for k in K if k[0] in sys.argv[1:] and k[1] is None]
    R=[]
    for r in ex.map(run,K):
        R+=r
        for x in r: print(x['s'],x['t'],x['stain'] if 'stain' in x else '',x.get('err') or f"{x['i']}->{x['j']} dist {x['dist']} coef {x['g'][0]:+.3f} +- {x['se'][0]:.3f}  tilt {np.round(x['g'][1:],3)} +- {np.round(x['se'][1:],3)} cc {x['cc']:.2f}",flush=True)
        json.dump(R,open(B+('joint/gap_test.json' if len(sys.argv)>1 else 'joint/gap.json'),'w'))
