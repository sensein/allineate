"""Where does each photo lie in the MRI? Exhaustive search on a GPU: cutting-plane tilt (pitch, yaw), position along the cutting direction,
in-plane rotation, flip and scale. Score: correlation of the locally normalised gray/white pattern plus outline inside the dilated tissue mask."""
import sys,json,os; pass
from prep import *; import torch,time
dev='cuda' if torch.cuda.is_available() else 'cpu'; PX=.96; N=256
HELD={'155','156','157'}                       # samples reserved for a later test: never searched
def norm3(v,m,mm,px):
    s=mm/px; f=lambda x:ndi.gaussian_filter(x,s); d=np.maximum(f(m.astype(np.float32)),1e-3); mu=f(np.where(m,v,0))/d; sd=np.sqrt(np.maximum(f(np.where(m,(v-mu)**2,0))/d,1e-8)); g=np.median(sd[m]); return np.where(m,np.clip((v-mu)/np.maximum(sd,.5*g),-2.5,2.5),0)
def volume():
    v,_=mri(); v=v[:400,:350,:160]; v=v.reshape(200,2,175,2,80,2).mean((1,3,5)); m=ndi.binary_opening(ndi.gaussian_filter(v,.7)>18.8); lab,n=ndi.label(m); sz=ndi.sum(m,lab,range(1,n+1)); m=lab==1+np.argmax(sz)
    return np.where(m,.35*norm3(np.log(np.maximum(v,1)),m,5,PX),-1).astype(np.float32)
def tilt(V,pitch,yaw):
    """V[A,S,R] resampled so that axis 0 is the cutting direction; pitch turns it in the A-S plane, yaw in the A-R plane. Returns volume and matrix M, c with index_old = M (index_new - c_new) + c_old"""
    p,y=np.radians([pitch,yaw]); Rp=np.array([[np.cos(p),-np.sin(p),0],[np.sin(p),np.cos(p),0],[0,0,1]]); Ry=np.array([[np.cos(y),0,-np.sin(y)],[0,1,0],[np.sin(y),0,np.cos(y)]]); M=Rp@Ry
    n=np.array([240,220,120]); cn=(n-1)/2; co=(np.array(V.shape)-1)/2; g=torch.stack(torch.meshgrid(*[torch.arange(k,device=dev,dtype=torch.float32) for k in n],indexing='ij'),-1)-torch.tensor(cn,device=dev,dtype=torch.float32)
    q=g@torch.tensor(M.T,device=dev,dtype=torch.float32)+torch.tensor(co,device=dev,dtype=torch.float32); sh=torch.tensor(V.shape,device=dev,dtype=torch.float32); q=(2*q/(sh-1)-1).flip(-1)
    T=torch.tensor(V,device=dev)[None,None]+1; return torch.nn.functional.grid_sample(T,q[None],align_corners=True)[0,0],M,cn,co
def template(p,mirror=False):
    m=p['mask']; t=np.where(m,-.35*localnorm(p['L'],m,5,.48),-1).astype(np.float32); md=ndi.binary_dilation(m,iterations=4).astype(np.float32)
    if mirror: t,md,m=t[:,::-1].copy(),md[:,::-1].copy(),m[:,::-1]
    ys,xs=np.nonzero(m); return torch.tensor(t+1,device=dev),torch.tensor(md,device=dev),(ys.mean(),xs.mean())
class Vol:
    def __init__(s,W): s.W=W; P=torch.zeros((W.shape[0],N,N),device=dev); P[:,:W.shape[1],:W.shape[2]]=W; s.F=torch.fft.rfft2(P); s.F2=torch.fft.rfft2(P*P)
def search(vol,tp,rots,scales,flips=(0,)):
    """best score per cutting position, with the pose that gave it. Template pixel q (128x128 at PX) shows photo pixel Rm (q - 64) + centre"""
    t,md,c=tp; n=128; best=torch.full((vol.F.shape[0],),-1.,device=dev); pose=torch.zeros((vol.F.shape[0],5),device=dev); H,W=t.shape
    g=torch.stack(torch.meshgrid(torch.arange(n,device=dev),torch.arange(n,device=dev),indexing='ij'),-1).float()-n/2
    for fl in flips:
        for sc in scales:
            for r in rots:
                th=np.radians(r); R=np.array([[np.cos(th),-np.sin(th)],[np.sin(th),np.cos(th)]])*(PX/.48)/sc
                if fl: R=R@np.diag([1.,-1.])
                q=g@torch.tensor(R.T,device=dev,dtype=torch.float32)+torch.tensor(c,device=dev,dtype=torch.float32); q=torch.stack([2*q[...,1]/(W-1)-1,2*q[...,0]/(H-1)-1],-1)[None]
                a=torch.nn.functional.grid_sample(t[None,None],q,align_corners=True)[0,0]; w=(torch.nn.functional.grid_sample(md[None,None],q,align_corners=True)[0,0]>.5).float(); k=w.sum()
                a=(a-(a*w).sum()/k)*w; sa=(a*a).sum().sqrt(); fa=torch.fft.rfft2(a,(N,N)).conj(); fw=torch.fft.rfft2(w,(N,N)).conj()
                x=torch.fft.irfft2(vol.F*fa,(N,N)); s1=torch.fft.irfft2(vol.F*fw,(N,N)); s2=torch.fft.irfft2(vol.F2*fw,(N,N)); z=(x/(sa*(s2-s1*s1/k).clamp_min(1e-3*k).sqrt())).flatten(1); v,j=z.max(1); u=v>best
                best[u]=v[u]; pose[u]=torch.stack([torch.full_like(v,fl),torch.full_like(v,sc),torch.full_like(v,r),torch.div(j,N,rounding_mode='floor').float(),(j%N).float()],1)[u]
    return best,pose
def photos():
    f=B+'data/photo_templates.npz'
    if not os.path.exists(f):
        from concurrent.futures import ProcessPoolExecutor
        S=sorted({re.search(r'sample-(\w+)_',q)[1] for q in glob.glob(B+'data/photos/*.jpg')}-HELD,key=int)
        with ProcessPoolExecutor(8) as ex: P=list(ex.map(lambda_photo,S))
        np.savez_compressed(f,S=S,period=[p['period'] for p in P],**{f'L{i}':p['L'].astype(np.float16) for i,p in enumerate(P)},**{f'm{i}':p['mask'] for i,p in enumerate(P)})
    d=np.load(f)
    if HELD&{str(s) for s in d['S']}: raise SystemExit('held-out sample among the photos')
    return [(str(s),dict(L=d[f'L{i}'].astype(np.float32),mask=d[f'm{i}'])) for i,s in enumerate(d['S'])]
def lambda_photo(s): return photo(s,out=.48)
if __name__=='__main__':
    t0=time.time(); P=photos(); V=volume(); print(dev,len(P),'photos',round(time.time()-t0)); T=[(s,template(p)) for s,p in P]; TM=[(s,template(p,True)) for s,p in P]
    out={}
    for pitch in range(-40,41,8):
        for yaw in (-16,-8,0,8,16):
            W,_,_,_=tilt(V,pitch,yaw); vol=Vol(W); r=[]
            for s,tp in T: b,po=search(vol,tp,(75,90,105),(1.0,1.08)); r.append(b.cpu().numpy())
            out[f'{pitch},{yaw}']=np.array(r); m=np.array(r).max(1); print('pitch',pitch,'yaw',yaw,'mean best score %.4f'%m.mean(),'front %.3f mid %.3f back %.3f'%(m[:36].mean(),m[36:80].mean(),m[80:].mean()),round(time.time()-t0),flush=True)
    np.savez_compressed(B+'data/tiltscan.npz',S=[s for s,_ in P],**out)
