import sys; from geom import *; from prep import *; from slab_landmarks import FILE; import json,matplotlib; matplotlib.use('Agg'); import matplotlib.pyplot as plt
V=np.load(B+'data/mri/flip2_024.npy',mmap_mode='r'); A24=np.linalg.inv(np.load(B+'data/mri/flip2_024_aff.npy')); PX=.25
def plane(P,h,w,G=None):
    if G is None: X,Y=np.meshgrid((np.arange(w)+.5)*PX,(np.arange(h)+.5)*PX)
    else: X,Y=(G+.5)*PX
    return X,Y
def smp_mri(P,h,w,G=None): X,Y=plane(P,h,w,G); r=np.einsum('ij,jkl->ikl',P,np.stack([X,Y,np.ones_like(X)])); i=np.einsum('ij,jkl->ikl',A24[:3,:3],r)+A24[:3,3][:,None,None]; lo=[max(0,int(q.min())-2) for q in i]; hi=[int(q.max())+3 for q in i]; return ndi.map_coordinates(np.asarray(V[lo[0]:hi[0],lo[1]:hi[1],lo[2]:hi[2]]),i-np.array(lo)[:,None,None],order=1,cval=0)
def smp_slab(f,Q,h,w,G=None): d=np.load(f); x,sp=d['cor'],d['sp']/1000; X,Y=plane(None,h,w,G); u=Q[:,0][:,None,None]*X+Q[:,1][:,None,None]*Y+Q[:,2][:,None,None]; return ndi.map_coordinates(x,[u[1]/sp[1]-.5,u[0]/sp[2]-.5],order=1,cval=0)
def edges(ax,x,c,thr=18.0):
    m=ndi.gaussian_filter(x,1.5)>thr; l=np.where(m,localnorm(np.log(np.maximum(x,1)),m,5,PX),np.nan); l=np.where(m,ndi.gaussian_filter(np.nan_to_num(l),1.2),np.nan); ax.contour(l,[0.1],colors=[c],linewidths=.6); ax.contour(m.astype(float),[.5],colors=['#ffcc00'],linewidths=.6)
if __name__=='__main__':
    link,sm=sys.argv[1],sys.argv[2]
    for s in map(int,sys.argv[3:]):
        p=photo(s,out=PX); h,w=p['L'].shape; d=np.load(B+f'data/five_{link}_{s}_{sm}.npz'); P,G=d['P'],d['G']; ys,xs=np.nonzero(p['mask']); fig,ax=plt.subplots(2,1,figsize=(11,15*(np.ptp(ys)/np.ptp(xs))+.6))
        for a,g,t in zip(ax,(None,G),('affine','affine + diffeomorphic')):
            a.imshow(p['L'],cmap='gray',vmin=60,vmax=225)
            if link=='mri': edges(a,smp_mri(P,h,w,g),'#ff3030')
            else: x=smp_slab(FILE[s],P,h,w,g); q=np.load(FILE[s]); b=float(q['b']); lev=np.median(q['cor'][q['tissue']]); edges(a,np.maximum(x-b,0),'#30c0ff',.3*(lev-b))
            a.set_xlim(xs.min()-8,xs.max()+8); a.set_ylim(ys.max()+8,ys.min()-8); a.axis('off'); a.set_title(f'{link} on photo {s}: {t}',fontsize=9)
        plt.tight_layout(pad=.3); plt.savefig(B+f'fig/ov_{link}_{s}.png',dpi=95); plt.close()
