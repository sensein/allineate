"""Second pass for the weak slabs: every stain of every session, both contrasts, affine held near a similarity (penalty on the 2 x 2 part), choice by outline overlap; then the same warp."""
import sys; sys.argv=['x']+sys.argv[1:]; from five import *; from gsearch import Vol,search; from slab2photo import slab as slabimg,tmpl; import all_sections as AS
def fit_reg(F,M,Fm,Mm,lam=3.,iters=(200,200,200)):
    h,w=F.shape; md=ndi.binary_dilation(Fm,iterations=8); ys,xs=np.nonzero(md); k=np.random.default_rng(0).permutation(len(ys))[:60000]; ys,xs=ys[k],xs[k]; p=g(np.stack([xs,ys],1)); c=p.mean(0); d=torch.zeros(6,device=dev,requires_grad=True); sz=g([w,h])
    for lv,n in enumerate(iters):
        s=(8,4,1.5)[lv]; T=g(ndi.gaussian_filter(F,s)[ys,xs]); I=g(ndi.gaussian_filter(M,s))[None,None]; O=g(ndi.gaussian_filter(Fm.astype(np.float32),s)[ys,xs]); Oi=g(ndi.gaussian_filter(Mm.astype(np.float32),s))[None,None]; op=torch.optim.Adam([d],lr=(.2,.1,.03)[lv])
        for _ in range(n):
            D=d[:4].reshape(2,2)*.02; A=torch.eye(2,device=dev)+D; q=((p-c)@A.T+c+d[4:]*4); G=(2*q/(sz-1)-1)[None,None]; b=torch.nn.functional.grid_sample(I,G,align_corners=True,padding_mode='border')[0,0,0]; o=torch.nn.functional.grid_sample(Oi,G,align_corners=True,padding_mode='border')[0,0,0]
            sym=(D+D.T)/2; l=-mi(T,b,None)+((o-O)**2).mean()*2+lam*(sym**2).sum()*4; op.zero_grad(); l.backward(); op.step()
    A=(torch.eye(2,device=dev)+d[:4].reshape(2,2)*.02).detach().cpu().numpy(); t=(c-g(A)@c+d[4:].detach()*4).cpu().numpy(); return A,(t+.5-A@np.array([.5,.5]))*PX
OUT2=B+'data/refit/'; os.makedirs(OUT2,exist_ok=True)
for s in sys.argv[1:]:
    p48=photo(s,out=.48); t=np.where(p48['mask'],-.35*localnorm(p48['L'],p48['mask'],5,.48),-1)+1; a,b=[q//2*2 for q in t.shape]; vol=Vol(g(t[:a,:b].reshape(a//2,2,b//2,2).mean((1,3)))[None]); p=photo(s,out=PX); h,w=p['L'].shape; Fm=p['mask']; F=norm_img(-p['L'],Fm); cand=[]
    for st,fs in AS.plan()[s].items():
        for f in fs:
            l,m=slabimg(f)
            if m.sum()*.48**2<150: continue
            ys,xs=np.nonzero(m)
            for sign in (1,-1):
                v,po=search(vol,tmpl(l,m,sign),range(0,360,6),(.94,1.0,1.06),(0,)); Q=slab_pose(po[0].cpu().numpy().tolist(),(ys.mean(),xs.mean())); x,b0,lev=slab_at(f,Q,h,w); Mm=fg_slab(x,b0,lev); A,t_=fit_reg(F,norm_img(np.log(np.maximum(x-b0,1)),Mm),Fm,Mm); Q1=np.c_[Q[:,:2]@A,Q[:,:2]@t_+Q[:,2]]; x,b0,lev=slab_at(f,Q1,h,w); Ms=fg_slab(x,b0,lev); near=ndi.binary_dilation(Fm,iterations=8); dc=float(2*(Ms&Fm).sum()/((Ms&near).sum()+Fm.sum())); M=norm_img(np.log(np.maximum(x-b0,1)),Ms); w_=Fm&Ms; mm=float(mi(g(F[w_][::7]),g(M[w_][::7]),None)) if w_.sum()>5000 else 0; cand.append((dc+2*mm,dc,mm,st,f,sign,Q1,float(v[0]),float(po[0][2])))
    cand.sort(key=lambda c:-c[0]); _,dc,mm,st,f,sign,Q1,sc,rot=cand[0]; x,b0,lev=slab_at(f,Q1,h,w); Ms=fg_slab(x,b0,lev); G=deform(F,norm_img(np.log(np.maximum(x-b0,1)),Ms,sign),(6.,2.),15); J=jac(G)[Fm]; old=json.load(open(B+f'data/all/{s}.json')); z=np.load(B+f'data/all/{s}.npz'); old.update(stain=st,file=os.path.basename(f),contrast=sign,search_score=sc,refit=True); old['slab']=dict(matrix=Q1.tolist(),jacobian=[float(J.min()),float(J.max())],folded=float((J<=0).mean()),outline_dice=[dc,dc],scales=np.linalg.svd(Q1[:,:2],compute_uv=False).tolist()); old['flags']=[k for k,c in dict(poor_outline=dc<.85,odd_scale=not all(.88<q<1.14 for q in old['slab']['scales'])).items() if c]; np.savez_compressed(OUT2+s+'.npz',slab=G.astype(np.float32),mri=z['mri']); json.dump(old,open(OUT2+s+'.json','w')); print(s,st,os.path.basename(f)[-18:-4],'dice %.2f mi %.3f'%(dc,mm),'rot %.0f'%rot,'scales',np.round(old['slab']['scales'],2),old['flags'],'| others',[(c[3],c[5],round(c[1],2),round(c[2],3)) for c in cand[1:4]],flush=True)
