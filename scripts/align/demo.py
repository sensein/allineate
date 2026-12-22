from overlay import *; from blind_read import RD; import matplotlib.pyplot as plt
K=json.load(open(B+'data/blind_key.json')); D=B+'data/mri/'
def at(G,p): c=[[p[1]/PX-.5],[p[0]/PX-.5]]; return (np.array([ndi.map_coordinates(q,c,order=1)[0] for q in G])+.5)*PX
# 1. slab to MRI, composed through the photo
r=[]
for s,i,n,a,m,l in RD:
    if m is None or l is None: continue
    p=np.array(a)+K[f'{s},{i},0']; m=np.array(m)+K[f'{s},{i},1']; l=np.array(l)+K[f'{s},{i},2']; Gm,Gs=[np.load(B+f'data/five_{k}_{s}_6.0_15.npz')['G'] for k in ('mri','slab')]; q=l-(at(Gs,p)-p)                     # slab point brought to the photo (first order)
    r.append((s,n,float(np.linalg.norm(m-l)),float(np.linalg.norm(m-at(Gm,q)))))
v=np.array([x[2:] for x in r]); print('slab to MRI n',len(r),'affine median %.2f 90th %.2f max %.2f; diffeo median %.2f 90th %.2f max %.2f mm'%(np.median(v[:,0]),np.percentile(v[:,0],90),v[:,0].max(),np.median(v[:,1]),np.percentile(v[:,1],90),v[:,1].max())); print({s:round(float(np.median([x[3] for x in r if x[0]==s])),2) for s in (37,60,73,99,128)})
# 2. labels
b=nib.load(D+'infrasupra.nii.gz'); L=np.asanyarray(b.dataobj).astype(np.uint8); w=nib.load(D+'wholehemi.nii.gz'); W=np.asanyarray(w.dataobj); Ab,Aw=b.affine,w.affine
idx=np.stack(np.meshgrid(*[np.arange(0,n,3) for n in L.shape],indexing='ij'),0).reshape(3,-1); ras=Ab[:3,:3]@idx+Ab[:3,3:]; j=np.round(np.linalg.inv(Aw)[:3,:3]@ras+np.linalg.inv(Aw)[:3,3:]).astype(int); ok=((j>=0)&(j<np.array(W.shape)[:,None])).all(0); a=L[tuple(idx[:,ok])]; c=W[tuple(j[:,ok])].astype(int); print('confusion block label (rows 0-3) x whole hemisphere (0-3)\n',np.array([[((a==x)&(c==y)).sum() for y in range(4)] for x in range(4)])); print('Dice',{x:round(float(2*((a==x)&(c==x)).sum()/((a==x).sum()+(c==x).sum())),3) for x in (1,2,3)})
for x,n in ((2,'label 2'),(3,'label 3')):
    d=ndi.distance_transform_edt(L==x)*.12; from skimage.morphology import skeletonize; sk=skeletonize(L==x); t=2*d[sk]; print(n,'thickness (twice the distance at the skeleton) median %.2f, 10th %.2f, 90th %.2f mm'%(np.median(t),*np.percentile(t,[10,90])))
d=ndi.distance_transform_edt(L>=2)*.12; print('RAS box of the block',(Ab@[0,0,0,1])[:3].round(1),(Ab@[*L.shape,1])[:3].round(1))
def lab_at(P,h,w_,G,vol,A,o=0): X,Y=plane(P,h,w_,G); q=np.einsum('ij,jkl->ikl',P,np.stack([X,Y,np.ones_like(X)])); i=np.einsum('ij,jkl->ikl',np.linalg.inv(A)[:3,:3],q)+np.linalg.inv(A)[:3,3][:,None,None]; return ndi.map_coordinates(vol,i,order=0,cval=0)
for s in (37,60,73,99,128):
    p=photo(s,out=PX); h,wd=p['L'].shape; P=np.load(B+f'data/five_mri_{s}_6.0_15.npz')['P']; print(s,'pixels cutting the block',int((lab_at(P,h,wd,None,L,Ab)>0).sum()*PX**2),'mm2')
# 3. picture: slab in the photo frame with labels brought through the MRI
fig,ax=plt.subplots(1,2,figsize=(15,5.2))
for a,s in zip(ax,(60,37)):
    p=photo(s,out=PX); h,wd=p['L'].shape; dm,ds=[np.load(B+f'data/five_{k}_{s}_6.0_15.npz') for k in ('mri','slab')]; x=smp_slab(FILE[s],ds['P'],h,wd,ds['G']); WL=lab_at(dm['P'],h,wd,dm['G'],np.asarray(W,dtype=np.uint8),Aw); BL=lab_at(dm['P'],h,wd,dm['G'],L,Ab)
    a.imshow(x,cmap='gray',vmin=0,vmax=np.percentile(x[x>20],99.3)); a.contour(WL>=2,[.5],colors=['#30c0ff'],linewidths=.7); a.contour(WL>=3,[.5],colors=['#ffcc33'],linewidths=.7)
    if BL.any(): a.contour(BL>=2,[.5],colors=['#ff4040'],linewidths=1.1); a.contour(BL>=3,[.5],colors=['#ff40ff'],linewidths=1.1)
    ys,xs=np.nonzero(p['mask']); a.set_xlim(xs.min()-8,xs.max()+8); a.set_ylim(ys.max()+8,ys.min()-8); a.axis('off'); a.set_title(f'slab {s}, NN, with MRI labels',fontsize=9)
plt.tight_layout(pad=.4); plt.savefig(B+'fig/labels_on_slab.png',dpi=100)
