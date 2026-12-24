"""Own placement of each slab in the MRI, once per stain and once from the photo: affine with free plane (9 numbers), score = squared local correlation
(window 2 mm) of five sheets with the MRI at their depths. Several starts. The curvature of the score gives how well each number is held."""
import sys,json,os,glob,re; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B,B+'joint']; import numpy as np,torch; from scipy import ndimage as ndi
dev='cuda' if torch.cuda.is_available() else 'cpu'; SP=.953; PX=.24; REC=json.load(open(B+'data/transforms_all.json'))['sections']; g=lambda x:torch.tensor(np.asarray(x),device=dev,dtype=torch.float32)
V=np.load(B+'data/mri/flip2_024.npy').astype(np.float32); Ai=g(np.linalg.inv(np.load(B+'data/mri/flip2_024_aff.npy'))); LV=(1.,.5,.25)
def mrivol():
    l=np.log(np.maximum(V,6.)); return [g(ndi.gaussian_filter(l,s/PX))[None,None] for s in LV]
VS=None
def gk(sig): r=int(3*sig/PX); k=torch.exp(-.5*(torch.arange(-r,r+1,device=dev)*PX/sig)**2); return k/k.sum()
def gf(x,k): r=len(k)//2; n=x.shape[0]; x=torch.nn.functional.conv2d(x[:,None],k[None,None,:,None],padding=(r,0)); return torch.nn.functional.conv2d(x,k[None,None,None],padding=(0,r))[:,0]
def sheets(f,sel=(0,2,4,6,8)):
    d=np.load(f); sp=d['sp'][1:]; o=d['off'][1:]; bg,sg=float(d['bg']),float(d['signal']); I=np.log(np.maximum(d['sh'][list(sel)]-bg,.05*sg)); m=d['tissue']; H,W=int(I.shape[1]*sp[0]/PX),int(I.shape[2]*sp[1]/PX); yy,xx=np.mgrid[:H,:W]; y,x=(yy+.5)*PX,(xx+.5)*PX; ij=[y/sp[0]-.5,x/sp[1]-.5]; I=np.array([ndi.map_coordinates(ndi.gaussian_filter(q,.8),ij,order=1,mode='nearest') for q in I]); m=ndi.map_coordinates(m.astype(np.float32),ij,order=1)>.5
    return I,m,np.stack([x+o[1],y+o[0]],-1),d['f'][list(sel)]
def score(W,D,lv,k):
    """D: images (level list), mask weight, points. mean squared local correlation"""
    I,w,xy,f=D; r=xy@W[:,:2].T+W[:,2]; n=torch.linalg.cross(W[:,0],W[:,1]); n=n/n.norm(); R=r[None]-(g(f)-.5)[:,None,None,None]*SP*n; i=R@Ai[:3,:3].T+Ai[:3,3]; sh=g(V.shape); q=(2*i/(sh-1)-1).flip(-1); b=torch.nn.functional.grid_sample(VS[lv],q[None],align_corners=True,padding_mode='border')[0,0]; a=I[lv]
    ma,mb=gf(a,k),gf(b,k); va=gf(a*a,k)-ma*ma; vb=gf(b*b,k)-mb*mb; cab=gf(a*b,k)-ma*mb; e=.01; cc=cab*cab/((va+e)*(vb+e)); return (cc*w).sum()/(w.sum()*len(f))
def prep(I,m,xy,f):
    md=ndi.binary_dilation(m,iterations=int(.8/PX)).astype(np.float32); L=[g(np.array([ndi.gaussian_filter(q,(s**2-.2**2)**.5/PX if s>.2 else 0) for q in I])) for s in LV]; return L,g(md),g(xy),f
def fit(D,W0,start=(0,0,0),iters=(80,80,120),free=9):
    """start: height (mm) and two tilts (rad) added to W0"""
    k=gk(2.0); I,w,xy,f=D; c=(xy*w[...,None]).sum((0,1))/w.sum(); W0=g(W0); n=torch.linalg.cross(W0[:,0],W0[:,1]); n=n/n.norm(); o=W0[:,:2]@c+W0[:,2]; A0=W0[:,:2]+torch.outer(n,g(start[1:])); o=o+n*start[0]; d=torch.zeros(9,device=dev,requires_grad=True); S0=g([.02]*6+[1.]*3)
    def mk(d): e=d*S0; A=A0+e[:6].reshape(3,2); return torch.cat([A,(o+e[6:]-A@c)[:,None]],1)
    for lv,n_ in enumerate(iters):
        op=torch.optim.Adam([d],lr=(.15,.06,.02)[lv])
        for _ in range(n_): l=-score(mk(d),D,lv,k); op.zero_grad(); l.backward(); op.step()
    H=torch.autograd.functional.hessian(lambda d:-score(mk(d),D,1,k),d.detach()) if len(f)<2 or True else None
    # change of variables: height and tilts along n of the result, in-plane rest
    return mk(d).detach().cpu().numpy().astype(float),float(-l),H.cpu().numpy(),c.cpu().numpy()
def photo_sheet(s):
    from prep import photo
    p=photo(s,out=PX); L=np.log(np.maximum(p['L'],1e-3)) if p['L'].min()>=0 else p['L']; m=p['mask']; L=np.where(m,p['L'],np.percentile(p['L'][m],99.5)); L=-(L-L.mean())/L[m].std()*.3; H,W=L.shape; yy,xx=np.mgrid[:H,:W]; return L[None].astype(np.float32),m,np.stack([(xx+.5)*PX,(yy+.5)*PX],-1),np.array([.5])
STARTS=[(0,0,0),(1.2,0,0),(-1.2,0,0),(0,.06,0),(0,-.06,0),(0,0,.06),(0,0,-.06)]
if __name__=='__main__':
    import time; VS=mrivol(); i,n=int(sys.argv[1]),int(sys.argv[2]); OUT=B+'joint/own/'; os.makedirs(OUT,exist_ok=True)
    for s in sorted(REC,key=int)[i::n]:
        if os.path.exists(OUT+s+'.json'): continue
        P=np.array(REC[s]['mri']['matrix']); Q=np.array(REC[s]['slab']['matrix']); out={}; t0=time.time(); Qi=np.linalg.inv(np.vstack([Q,[0,0,1]]))
        for f in [None]+sorted(glob.glob(B+f'joint/sheets/{s}_*.npz')):
            k='photo' if f is None else os.path.basename(f).split('_')[1]; D=prep(*(photo_sheet(s) if f is None else sheets(f))); W0=P if f is None else P@Qi; R=[]
            for st in STARTS: W,v,H,c=fit(D,W0,st); R.append((v,W,H,c))
            with torch.no_grad(): v0=float(score(g(W0),D,2,gk(2.0)))
            R.sort(key=lambda r:-r[0]); W,H,c=R[0][1:]; hs=[]
            for v,w_,_,c_ in R: n_=np.cross(W[:,0],W[:,1]); n_/=np.linalg.norm(n_); hs.append([v,*((w_-W)@np.r_[c,1]@n_,),*(np.degrees((w_-W)[:,:2].T@n_))])
            out[k]=dict(W=W.tolist(),score=R[0][0],before=v0,hess=H.tolist(),center=c.tolist(),starts=np.round(hs,3).tolist())
            M=W if f is None else W@np.vstack([Q,[0,0,1]]); out[k]['photo_to_mri']=M.tolist(); n0=np.cross(P[:,0],P[:,1]); n0/=np.linalg.norm(n0); e=(M-P); cp=np.array([55,36,1.]); print(s,k,'score %.3f -> %.3f'%(v0,R[0][0]),'height %+.2f tilt %+.1f %+.1f deg vs old; starts within .15 mm/.5 deg: %d of %d'%(e@cp@n0,*np.degrees(e[:,:2].T@n0),sum(abs(h[1])<.15 and max(map(abs,h[2:]))<.5 for h in hs),len(hs)),'%.0f s'%(time.time()-t0),flush=True)
        json.dump(out,open(OUT+s+'.json','w'))
