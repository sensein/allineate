"""Distance between the back face of one slab and the front face of the next, from structure alone. A border that shifts by v (mm in the plane per mm of depth)
inside the slabs must shift by d = v * g + smooth in-plane difference across a step g. g may tilt: g = g0 + ga*a + gb*b. v is measured twice, in the slab in
front and in the one behind; using one as instrument for the other removes the pull towards zero that noise in v would cause."""
import sys,os,json,glob,re; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B,B+'joint']
import numpy as np; from scipy import ndimage as ndi
PX=.12; SP=.953; E=np.load(B+'joint/frame.npz')['E']; REC=json.load(open(os.environ.get('TRANSFORMS',B+'data/transforms_all.json')))['sections']
def flow(I,z,m,win=1.0):
    zc=z-z.mean(); Iz=np.tensordot(zc,I,1)/(zc**2).sum(); return lk(I.mean(0),Iz,m,win)
def lk(M,Iz,m,win,reg=.05):
    gy,gx=np.gradient(M,PX); f=lambda q:ndi.gaussian_filter(np.where(m,q,0),win/PX,truncate=3); a,b,c=f(gx*gx),f(gx*gy),f(gy*gy); p,q=f(gx*Iz),f(gy*Iz); lam=reg*np.median((a+c)[m])+1e-9; a=a+lam;c=c+lam; D=a*c-b*b; return np.stack([-(c*p-b*q)/D,-(a*q-b*p)/D],-1),np.where(m,a+c,0)
def norm(x,m,mm=3.0):
    s=mm/PX; f=lambda q:ndi.gaussian_filter(q,s,truncate=3); d=np.maximum(f(m.astype(np.float32)),1e-3); l=np.where(m,x,0).astype(np.float32); mu=f(l)/d; sd=np.sqrt(np.maximum(f(np.where(m,(l-mu)**2,0))/d,1e-8)); g=np.median(sd[m]); return np.where(m,np.clip((l-mu)/np.maximum(sd,.5*g),-2.5,2.5),0).astype(np.float32)
class Sl:
    """sheets of a slab on a grid of the block frame. M: photo mm -> scanner mm, Q: photo mm -> slab mm"""
    def __init__(s,f,M,Q,grid):
        d=np.load(f); a,b=grid; Mb=(E@M)[:2]; x=np.stack([a-Mb[0,2],b-Mb[1,2]],-1)@np.linalg.inv(Mb[:,:2]).T; u=x@Q[:,:2].T+Q[:,2]; o=d['off']; sp=d['sp']; ij=[(u[...,1]-o[1])/sp[1]-.5,(u[...,0]-o[2])/sp[2]-.5]
        s.f=d['f']; bg=float(d['bg']); sg=float(d['signal']); s.I=np.array([np.log(np.maximum(ndi.map_coordinates(q,ij,order=1)-bg,.05*sg)) for q in d['sh']],np.float32); s.m=(ndi.map_coordinates(d['tissue'].astype(np.float32),ij,order=1)>.5)&(ndi.gaussian_filter(s.I.min(0),2)>np.log(.15*sg)); s.T=float(d['T'])
def warp(B_,d): H,W=B_.shape; yy,xx=np.mgrid[:H,:W].astype(np.float32); return ndi.map_coordinates(B_,[yy+d[...,1]/PX,xx+d[...,0]/PX],order=1,mode='nearest')
def register(A,Bi,mA,mB,maxshift=6.):
    """dense in-plane shift d with Bi(x + d) = A(x), from coarse to fine"""
    e=[ndi.shift for _ in ()]; k=8; sm=lambda q,m:norm(q,m)
    a,b=[np.where(m,norm(q,m),0) for q,m in ((A,mA),(Bi,mB))]; H,W=a.shape; H8,W8=H//k*k,W//k*k; r=lambda q:q[:H8,:W8].reshape(H8//k,k,W8//k,k).mean((1,3)); fa,fb=r(a),r(b); s=(2*fa.shape[0],2*fa.shape[1]); c=np.fft.irfft2(np.conj(np.fft.rfft2(fa,s))*np.fft.rfft2(fb,s),s); n=int(maxshift/PX/k)+1; w=np.full_like(c,-np.inf); ix=np.r_[0:n+1,-n:0]; w[np.ix_(ix,ix)]=c[np.ix_(ix,ix)]; i,j=np.unravel_index(w.argmax(),w.shape); i=i-s[0] if i>s[0]//2 else i; j=j-s[1] if j>s[1]//2 else j
    d=np.zeros((H,W,2),np.float32); d[...,0]=j*k*PX; d[...,1]=i*k*PX; yy,xx=np.mgrid[:H,:W]; X=np.stack([np.ones((H,W)),(xx-W/2)*PX/30,(yy-H/2)*PX/30],-1); X=np.concatenate([X,X[...,1:2]**2,X[...,1:2]*X[...,2:],X[...,2:]**2],-1)
    for blur,win,it,mode in ((.8,4.,6,'poly'),(.5,3.,4,'poly'),(.4,2.5,4,'field'),(.3,1.5,4,'field'),(.25,1.,3,'field')):
        ga=ndi.gaussian_filter(a,blur/PX)
        gb=ndi.gaussian_filter(b,blur/PX)
        for _ in range(it):
            q=warp(gb,d); m=mA&(warp(mB.astype(np.float32),d)>.5); m=ndi.binary_erosion(m,iterations=3)
            v,wt=lk((ga+q)/2,q-ga,m,win); v=np.clip(v,-.5,.5)
            if mode=='poly': k_=(wt>np.percentile(wt[m],30))&m; k_&=(np.add.outer(np.arange(H),np.arange(W))%7==0); w_=np.sqrt(wt[k_])[:,None]; c=np.stack([np.linalg.lstsq(X[k_]*w_,(d+v)[k_][:,j]*w_[:,0],rcond=None)[0] for j in (0,1)],-1); d=(X@c).astype(np.float32)
            else:
                w_=np.where(m,wt,0)+1e-6*wt.max(); s_=win/PX/2; den=ndi.gaussian_filter(w_,s_,truncate=3)+1e-12; d=np.stack([ndi.gaussian_filter(w_*(d+v)[...,j],s_,truncate=3)/den for j in (0,1)],-1).astype(np.float32)
    q=warp(b,d); m=mA&(warp(mB.astype(np.float32),d)>.5); g=lambda z:ndi.gaussian_filter(np.where(m,z,0),1.2/PX,truncate=3); cc=g(a*q)/np.sqrt(g(a*a)*g(q*q)+1e-6); return d,np.where(m,cc,0),m
def solve(d,v1,v2,w,m,ab,rng,nb=60,order=2):
    st=8; k=np.zeros_like(m); k[::st,::st]=True; e=ndi.binary_erosion(m,iterations=5); k&=e&(w>np.percentile(w[e],25)); a,b=ab[0][k],ab[1][k]; ca,cb=ab[2]; u,t=(a-ca)/30,(b-cb)/30; n=len(u); w_=np.minimum(w[k],np.percentile(w[k],90)); w_=w_/w_.mean(); D=d[k]; V1,V2=np.clip(v1[k],-2.5,2.5),np.clip(v2[k],-2.5,2.5)
    Pm=np.stack([u**i*t**j for i in range(order+1) for j in range(order+1-i)],1); q=Pm.shape[1]; G=np.stack([np.ones(n),u,t],1); Z0=np.zeros((n,q))
    mk=lambda V:np.r_[np.c_[Pm,Z0,V[:,:1]*G],np.c_[Z0,Pm,V[:,1:]*G]]; y=np.r_[D[:,0],D[:,1]]; X1,X2=mk(V1),mk(V2); W=np.r_[w_,w_]; blk=np.floor(a/8).astype(int)*1000+np.floor(b/8).astype(int); ub,bi=np.unique(blk,return_inverse=True); bi=np.r_[bi,bi]
    def iv(W): 
        out=[]
        for X,Z in ((X1,X2),(X2,X1)):
            r=W.copy()
            for _ in range(4):
                c=np.linalg.solve((Z*r[:,None]).T@X+1e-9*np.eye(X.shape[1]),(Z*r[:,None]).T@y); e=y-X@c; s=1.48*np.median(abs(e))+1e-6; r=W*np.minimum(1,1.5*s/np.maximum(abs(e),1e-9))
            out.append(c)
        return np.mean(out,0),out,e
    c,o,e=iv(W); bs=[]
    for _ in range(nb):
        n_=np.bincount(rng.integers(0,len(ub),len(ub)),minlength=len(ub))
        try: bs.append(iv(W*n_[bi])[0][-3:])
        except np.linalg.LinAlgError: pass
    ols=np.linalg.lstsq(X1*W[:,None]**.5,y*W**.5,rcond=None)[0][-3:]; vv=[float((W*np.r_[V1[:,0],V1[:,1]]*np.r_[V2[:,0],V2[:,1]]).sum()/np.sqrt((W*np.r_[V1[:,0],V1[:,1]]**2).sum()*(W*np.r_[V2[:,0],V2[:,1]]**2).sum()))]
    return dict(g=c[-3:].tolist(),cov=np.cov(np.array(bs).T).tolist(),both=[x[-3:].tolist() for x in o],ols=ols.tolist(),vv=vv[0],n=int(n),res=float(1.48*np.median(abs(e))),poly=c[:-3].reshape(2,q).tolist())
def files(s): return {os.path.basename(f).split('_')[1]:f for f in sorted(glob.glob(B+f'joint/sheets/{s}_*.npz'))}
def grid_of(Ms,w=127.,h=96.):
    c=np.concatenate([(np.c_[[0,w,0,w],[0,0,h,h],np.ones(4)]@(E@M).T)[:,:2] for M in Ms]); lo,hi=c.min(0),c.max(0); return np.meshgrid(np.arange(lo[0],hi[0],PX),np.arange(lo[1],hi[1],PX))
def zof(f): return -(f-.5)*SP                 # mm along +m (to the back) of a sheet, from the slab's middle
def crop(ms,g): ys,xs=np.nonzero(np.any(ms,0)); y0,y1,x0,x1=max(ys.min()-20,0),ys.max()+20,max(xs.min()-20,0),xs.max()+20; return slice(y0,y1),slice(x0,x1)
def slopes(sl,idx,m): J=[ndi.gaussian_filter(norm(sl.I[i],sl.m),.25/PX) for i in idx]; return flow(np.array(J),zof(sl.f[idx]),ndi.binary_erosion(sl.m,iterations=5))
def pair(s,t,Ms=None,Qs=None,self_=None,rng=None):
    """one record per stain. self_=(i,j,ia,ib): both faces from slab s (sheets i -> j), slopes from sheets ia and ib: known distance"""
    rng=rng or np.random.default_rng(1); M=[np.array((Ms or {}).get(x,REC[x]['mri']['matrix'] if x in REC else None)) for x in (s,t)]; Q=[np.array((Qs or {}).get(x,REC[x]['slab']['matrix'] if x in REC else None)) for x in (s,t)]; ab=grid_of(M); fs,ft=files(s),files(t); com=[k for k in ('NN','YO','LEC') if k in fs and k in ft]; out=[]; SA={k:Sl(fs[k],M[0],Q[0],ab) for k in com}; SB=SA if self_ else {k:Sl(ft[k],M[1],Q[1],ab) for k in com}
    if not com: return out
    c=crop([x.m for x in [*SA.values(),*SB.values()]],None); ab=[q[c] for q in ab]
    for x in {id(x):x for x in [*SA.values(),*SB.values()]}.values(): x.I=x.I[(slice(None),*c)]; x.m=x.m[c]
    ia,ib=(np.array(self_[2]),np.array(self_[3])) if self_ else (np.arange(0,5),np.arange(4,9))
    va={k:slopes(x,ia,None) for k,x in SA.items()}; vb={k:slopes(x,ib,None) for k,x in SB.items()}
    comb=lambda v:(sum(q*w[...,None] for q,w in v.values())/(sum(w for _,w in v.values())[...,None]+1e-9),sum(w for _,w in v.values()))
    for k in com:
        i,j=(self_[0],self_[1]) if self_ else (0,8); A,Bi=SA[k],SB[k]
        try:
            d,cc,m=register(A.I[i],Bi.I[j],A.m,Bi.m)
            if m.sum()*PX**2<200: continue
            v1,w1=comb(va); v2,w2=comb(vb); v2=np.stack([warp(v2[...,q].astype(np.float32),d) for q in (0,1)],-1); ys,xs=np.nonzero(m); cen=(float(ab[0][m].mean()),float(ab[1][m].mean())); w=np.sqrt(w1*np.maximum(warp(w2.astype(np.float32),d),0))*np.clip(cc,0,1)**2
            r=solve(d,v1,v2,w,m&(cc>.3),(*ab,cen),rng); known=zof(A.f[i])-zof(Bi.f[j]) if not self_ else 0
            r.update(s=s,t=t,stain=k,cen=cen,cc=float(np.median(cc[m])),area=float(m.sum()*PX**2/100),known=float(zof(A.f[i])-zof(Bi.f[j])),T=[A.T,Bi.T],d_med=float(np.median(np.linalg.norm(d[m]-np.median(d[m],0),axis=1)))); r['true']=float(zof(Bi.f[j])-zof(A.f[i])) if self_ else None; out.append(r)
        except (ValueError,np.linalg.LinAlgError,IndexError) as e: out.append(dict(s=s,t=t,stain=k,err=str(e)[:100]))
    return out
if __name__=='__main__':
    from concurrent.futures import ProcessPoolExecutor; import functools
    ex=ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))); mode=sys.argv[1]; J=[]
    if mode=='self':
        for s in ('24','37','60','73','99','113','117','128','152','161'): J+=[ex.submit(pair,s,s,self_=(3,5,(0,1,2),(6,7,8))),ex.submit(pair,s,s,self_=(2,6,(0,1),(7,8)))]
        R=[r for j in J for r in j.result()]; json.dump(R,open(B+'joint/self.json','w'))
        for r in R: print(r['s'],r['stain'],r.get('err') or 'true %.3f  measured %.3f +- %.3f  (both %s) plain LS %.3f  tilt per 30 mm %s +- %s  cc %.2f vv %.2f'%(r['true'],r['g'][0],r['cov'][0][0]**.5,[round(x[0],2) for x in r['both']],r['ols'][0],np.round(r['g'][1:],2),np.round([r['cov'][1][1]**.5,r['cov'][2][2]**.5],2),r['cc'],r['vv']),flush=True)
