"""Affine refinement of each photo in the MRI (9 free numbers: a plane in 3D with in-plane affine), from the coarse pose. Score: correlation of the
locally normalised gray/white pattern (own implementation in torch; no landmarks used). A weak pull towards the neighbours' cutting plane is optional."""
import sys,json; from geom import *; from gsearch import photos,localnorm,norm3,ndi,mri; import torch
dev='cuda' if torch.cuda.is_available() else 'cpu'
def vol48():
    v,_=mri(); m=ndi.binary_opening(ndi.gaussian_filter(v,.7)>18.3); lab,n=ndi.label(m); sz=ndi.sum(m,lab,range(1,n+1)); m=lab==1+np.argmax(sz); x=np.where(m,.35*norm3(np.log(np.maximum(v,1)),m,5,.48),-1).astype(np.float32); return x[:,::-1].copy()     # index order of the NIfTI at 0.48 mm
def sample(V,Ai,P,xy):          # V tensor [1,1,A,I,R]; P [3,3]; xy [n,2] photo mm
    r=xy@P[:,:2].T+P[:,2]; i=r@Ai[:3,:3].T+Ai[:3,3]; sh=torch.tensor(V.shape[2:],device=dev,dtype=torch.float32); g=(2*i/(sh-1)-1).flip(-1); return torch.nn.functional.grid_sample(V,g[None,None,None],align_corners=True,padding_mode='border')[0,0,0,0]
def fit(V,Vs,Ai,P0,t,m,iters=(150,150,200)):
    md=ndi.binary_dilation(m,iterations=4); ys,xs=np.nonzero(md); xy=torch.tensor(np.stack([(xs+.5)*.48,(ys+.5)*.48],1),device=dev,dtype=torch.float32); c=xy.mean(0); P0=torch.tensor(P0,device=dev,dtype=torch.float32); o=P0@torch.cat([c,torch.ones(1,device=dev)])
    d=torch.zeros(9,device=dev,requires_grad=True); S0=torch.tensor([.02]*6+[1.]*3,device=dev)         # steps: 0.02 in the matrix, 1 mm in place
    def P(): e=(d*S0).reshape(3,3) if False else torch.stack([d[:3]*.02,d[3:6]*.02,d[6:9]],1); A=P0[:,:2]+e[:,:2]; return torch.cat([A,(o+e[:,2]-A@c)[:,None]],1)
    for lv,n in enumerate(iters):
        s=(4,2,0)[lv]; T=torch.tensor(ndi.gaussian_filter(t,s)[ys,xs] if s else t[ys,xs],device=dev); W=Vs[lv]; op=torch.optim.Adam([d],lr=(.15,.08,.03)[lv]); a=T-T.mean()
        for k in range(n):
            b=sample(W,Ai,P(),xy); b=b-b.mean(); l=-(a*b).sum()/(a.norm()*b.norm()+1e-6); op.zero_grad(); l.backward(); op.step()
    return P().detach().cpu().numpy().astype(float),-float(l)
def main():
    X=vol48(); Vs=[torch.tensor(ndi.gaussian_filter(X,s) if s else X,device=dev)[None,None] for s in (4,2,0)]; Ai=torch.tensor(np.linalg.inv(AFF48),device=dev,dtype=torch.float32); C=coarse(); out={}
    for s,p in photos():
        t=np.where(p['mask'],-.35*localnorm(p['L'],p['mask'],5,.48),-1).astype(np.float32); P,r=fit(None,Vs,Ai,C[int(s)]['P'],t,p['mask']); _,r0=fit(None,Vs,Ai,C[int(s)]['P'],t,p['mask'],(0,0,1)); n=np.cross(P[:,0],P[:,1]); n/=np.linalg.norm(n); sv=np.linalg.svd(P[:,:2],compute_uv=False); out[s]=dict(P=P.tolist(),score=r,score0=r0,normal=n.tolist(),scales=sv.tolist()); print(s,'score %.3f -> %.3f'%(r0,r),'normal',n.round(3),'scales',sv.round(3),flush=True)
    json.dump(out,open(B+'data/affine.json','w'))
if __name__=='__main__': main()
