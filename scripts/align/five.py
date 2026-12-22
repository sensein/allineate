import sys; pass
from landmarks import *; from slab_landmarks import *; from prep import *; from affine import vol48,localnorm; import torch,SimpleITK as sitk,json
from fireants.io.image import Image as FI,BatchedImages; from fireants.registration.greedy import GreedyRegistration
dev='cuda'; PX=.25; SG={37:1,60:-1,73:1,99:1,128:1}; V24=np.load(B+'data/mri/flip2_024.npy'); A24=np.linalg.inv(np.load(B+'data/mri/flip2_024_aff.npy')); AF={int(k):np.array(v['P']) for k,v in json.load(open(B+'data/affine.json')).items()}
g=lambda x:torch.tensor(np.asarray(x),device=dev,dtype=torch.float32); VT=g(V24)[None,None]
def xy(h,w): X,Y=np.meshgrid((np.arange(w)+.5)*PX,(np.arange(h)+.5)*PX); return X,Y
def mri_at(P,h,w):
    X,Y=xy(h,w); r=np.einsum('ij,jkl->ikl',P,np.stack([X,Y,np.ones_like(X)])); i=g(np.einsum('ij,jkl->ikl',A24[:3,:3],r)+A24[:3,3][:,None,None]); sh=g(V24.shape); q=(2*i.permute(1,2,0)/(sh-1)-1).flip(-1); return torch.nn.functional.grid_sample(VT,q[None,None],align_corners=True)[0,0,0].cpu().numpy()
def slab_at(f,Q,h,w):
    d=np.load(f); x,sp=d['cor'],d['sp']/1000; X,Y=xy(h,w); u=Q[:,0][:,None,None]*X+Q[:,1][:,None,None]*Y+Q[:,2][:,None,None]; return ndi.map_coordinates(ndi.gaussian_filter(x,.6),[u[1]/sp[1]-.5,u[0]/sp[2]-.5],order=1,cval=0),float(d['b']),np.median(x[d['tissue']])
def norm_img(l,m,sign=1): return np.where(m,sign*.35*localnorm(l,m,5,PX),-1).astype(np.float32)
def fg_mri(x): return ndi.binary_opening(ndi.gaussian_filter(x,2)>18.0,iterations=2)
def fg_slab(x,b,lev): return ndi.binary_opening(ndi.gaussian_filter(x-b,2)>.3*(lev-b),iterations=2)
def mi(a,b,w,n=32):
    s=lambda x:((x-x.min())/(x.max()-x.min()+1e-6)*(n-1)); c=torch.arange(n,device=dev).float(); A=torch.exp(-.5*(s(a)[:,None]-c)**2); C=torch.exp(-.5*(s(b)[:,None]-c)**2); A=A/A.sum(1,True); C=C/C.sum(1,True); p=(A.T@(C))/len(a); return (p*((p+1e-9)/(p.sum(1,True)*p.sum(0,True)+1e-12)).log()).sum()
def fit2d(F,M,Fm,Mm,loss,sign=1,iters=(200,200,200)):
    """2D affine D (photo mm -> photo mm of the moving image already on the photo grid), Adam, three smoothing levels"""
    h,w=F.shape; md=ndi.binary_dilation(Fm,iterations=8); ys,xs=np.nonzero(md); k=np.random.default_rng(0).permutation(len(ys))[:60000]; ys,xs=ys[k],xs[k]; p=g(np.stack([xs,ys],1)); c=p.mean(0); d=torch.zeros(6,device=dev,requires_grad=True); sz=g([w,h])
    for lv,n in enumerate(iters):
        s=(8,4,1.5)[lv]; f=ndi.gaussian_filter(F if loss!='outline' else Fm.astype(np.float32),s); m=ndi.gaussian_filter(M if loss!='outline' else Mm.astype(np.float32),s); T=g(f[ys,xs]); I=g(m)[None,None]; op=torch.optim.Adam([d],lr=(.2,.1,.03)[lv])
        for _ in range(n):
            A=torch.eye(2,device=dev)+d[:4].reshape(2,2)*.02; q=(p-c)@A.T+c+d[4:]*4; b=torch.nn.functional.grid_sample(I,(2*q/(sz-1)-1)[None,None],align_corners=True,padding_mode='border')[0,0,0]
            if loss=='mi': l=-mi(T,b,None)
            else: a=T-T.mean(); e=b-b.mean(); l=-(a*e).sum()/(a.norm()*e.norm()+1e-6)*sign
            op.zero_grad(); l.backward(); op.step()
    A=(torch.eye(2,device=dev)+d[:4].reshape(2,2)*.02).detach().cpu().numpy(); t=(c-g(A)@c+d[4:].detach()*4).cpu().numpy(); return A,(t+.5-A@np.array([.5,.5]))*PX,-float(l)
def deform(F,M,sig=(3.,1.),kernel=15,iters=(200,200,100)):
    mk=lambda x:BatchedImages([FI(sitk.GetImageFromArray(x.astype(np.float32)),device=dev)]); a,b=mk(F),mk(M)
    r=GreedyRegistration(scales=[4,2,1],iterations=list(iters),fixed_images=a,moving_images=b,loss_type='cc',cc_kernel_size=kernel,optimizer_lr=.25,smooth_grad_sigma=sig[0],smooth_warp_sigma=sig[1],progress_bar=False); r.optimize(); w=r.get_warp_parameters(a,b)
    G=torch.nn.functional.affine_grid(w['affine'].float(),[1,1,*F.shape],align_corners=True)+w['grid']            # the warp is a displacement
    h,wd=F.shape; G=G[0].detach().cpu().numpy(); return np.stack([(G[...,0]+1)/2*(wd-1),(G[...,1]+1)/2*(h-1)])      # moving pixel (x, y) for every photo pixel
def jac(G): gy=np.gradient(G,axis=1); gx=np.gradient(G,axis=2); return gx[0]*gy[1]-gx[1]*gy[0]
def at(G,p): c=[[p[1]/PX-.5],[p[0]/PX-.5]]; return (np.array([ndi.map_coordinates(G[0],c,order=1)[0],ndi.map_coordinates(G[1],c,order=1)[0]])+.5)*PX
def summ(r,tag): v=np.array([x[2] for x in r]); per=' '.join(f"{s}:{np.median([x[2] for x in r if x[0]==s]):.2f}" for s in sorted({x[0] for x in r})); print(f'{tag:46s} median {np.median(v):.2f} mean {v.mean():.2f} 90th {np.percentile(v,90):.2f} max {v.max():.2f} mm | {per}',flush=True)
import logging; logging.disable(logging.WARNING)
if __name__=='__main__':
    TM=table(C0); TS=stable(); res={}; keep={}
    for s in (37,60,73,99,128):
        p=photo(s,out=PX); h,w=p['L'].shape; Fm=p['mask']; F=norm_img(-p['L'],Fm)
        for link in ('mri','slab'):
            for start in ('coarse',):
                if link=='mri': x=mri_at(C0[s]['P'],h,w); Mm=fg_mri(x); l=np.log(np.maximum(x,1)); sgn=(1,); T=[(n,a,b) for t,n,a,b in TM if t==s]; Mp=lambda q:C0[s]['P']@np.r_[q,1]
                else: x,b0,lev=slab_at(FILE[s],Q0[s],h,w); Mm=fg_slab(x,b0,lev); l=np.log(np.maximum(x-b0,1)); sgn=(1,-1); T=[(n,a,b) for t,n,a,b in TS if t==s]; Mp=lambda q:Q0[s]@np.r_[q,1]
                M=norm_img(l,Mm); E=lambda f:[(s,n,float(np.linalg.norm(Mp(f(a))-b))) for n,a,b in T]; R=res.setdefault(link,{}); R.setdefault('coarse',[]).extend(E(lambda q:q)); cand={}
                for ls in ('ncc','mi'):
                    c=[fit2d(F,M,Fm,Mm,ls,k) for k in (sgn if ls=='ncc' else (1,))]; j=int(np.argmax([q[2] for q in c])); cand[ls]=c[j]; R.setdefault('affine 2D, '+ls,[]).extend(E(lambda q:c[j][0]@q+c[j][1]))
                    if ls=='ncc': sg=sgn[j]
                # plane: MRI uses the 9-number fit
                if link=='mri': P1=AF[s]; x1=mri_at(P1,h,w); base=lambda q:P1@np.r_[q,1]; Mm1=fg_mri(x1); M1=norm_img(np.log(np.maximum(x1,1)),Mm1); R.setdefault('affine 3D (plane free), ncc',[]).extend([(s,n,float(np.linalg.norm(base(a)-b))) for n,a,b in T]); Pm=P1
                else: A,t,_=cand['mi']; Q1=np.c_[Q0[s][:,:2]@A,Q0[s][:,:2]@t+Q0[s][:,2]]; x1,b0,lev=slab_at(FILE[s],Q1,h,w); Mm1=fg_slab(x1,b0,lev); M1=norm_img(np.log(np.maximum(x1-b0,1)),Mm1,SG[s]); base=lambda q:Q1@np.r_[q,1]; Pm=Q1; print('  slab',s,'contrast sign',sg)
                for sm,kr in (((6.,2.),15),((3.,1.),15),((1.5,.5),15),((3.,1.),31),((6.,2.),31)):
                    G=deform(F,M1,sm,kr); J=jac(G)[ndi.binary_erosion(Fm,iterations=4)]; k=f'diffeo cc {kr}, smoothing {sm[0]}/{sm[1]}'; R.setdefault(k,[]).extend([(s,n,float(np.linalg.norm(base(at(G,a))-b))) for n,a,b in T]); keep.setdefault(k,[]).append((link,s,float(np.percentile(J,1)),float(J.min()),float(np.percentile(J,99)),float((J<=0).mean())))
                    np.savez_compressed(B+f'data/five_{link}_{s}_{sm[0]}_{kr}.npz',G=G.astype(np.float32),P=Pm,J=jac(G).astype(np.float32))
    for link in res:
        print('==',link)
        for k,r in res[link].items(): summ(r,k)
    for k,v in keep.items(): print(k,'Jacobian [1 %, min, 99 %, share folded]',[(a,b,round(c,2),round(d,2),round(e,2),round(f,4)) for a,b,c,d,e,f in v])
    json.dump(res,open(B+'data/five.json','w'))
