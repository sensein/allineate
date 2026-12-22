"""Is every slab at the right place along the normal? Border directions of the slab's middle against the MRI from 14 mm behind to 14 mm in front, each
small window free to shift by 3 mm in the plane. Also the local error in the plane at the published place (windows free to shift by 6 mm)."""
from common import *; import nibabel
AFF=np.array(json.load(open(B+'dandi108/000108/derivatives/EPIC/sub-MITU01/ses-MRI/anat/sub-MITU01_ses-MRI_flip-2_VFA.json'))['Affine']['nifti_voxel_to_scanner_RAS_mm']); IA=np.linalg.inv(AFF); V=np.load(B+'data/mri/flip2_012.npy',mmap_mode='r')
FIX=json.load(open(B+'rev244/stain_affine.json')) if os.path.exists(B+'rev244/stain_affine.json') else {}
def one(a):
    s,st=a; r=REC[s]; f=file(s,st)
    if f is None: return dict(s=s,st=st,err='no sheet')
    P,Q=np.array(r['mri']['matrix']),np.array(r['slab']['matrix']); X,Y=np.meshgrid(np.arange(PX/2,125,PX),np.arange(PX/2,92,PX)); A,t=Q[:,:2],Q[:,2]; c=FIX.get(s,{}).get(st)
    if c: A2,t2=np.array(c['A']),np.array(c['t']); A,t=A2@A,A2@t+t2
    q,m=sheet(f,X,Y,A,t); E=edges(q,m); ma=ndi.binary_dilation(m,iterations=3); n=np.cross(P[:,0],P[:,1]); n/=np.linalg.norm(n); n=-n; g=X[...,None]*P[:,0]+Y[...,None]*P[:,1]+P[:,2]; i0=(g@IA[:3,:3].T+IA[:3,3]); d=IA[:3,:3]@n; lo=np.maximum(np.floor((i0.reshape(-1,3)).min(0)-abs(d)*14.5).astype(int),0); hi=np.maximum(np.ceil((i0.reshape(-1,3)).max(0)+abs(d)*14.5).astype(int)+2,1); sub=np.asarray(V[lo[0]:hi[0],lo[1]:hi[1],lo[2]:hi[2]]); m4=m[::4,::4]; off=np.arange(-14,15); sc=[]
    for o in off:
        x=ndi.map_coordinates(sub,np.moveaxis(i0+o*d-lo,-1,0),order=1,mode='constant'); mm=ndi.binary_opening(ndi.gaussian_filter(x,1.5)>18); F=edges(np.log(np.maximum(x,1)),mm); sc.append(float(match(E,F,ma,2.9)[1][m4].mean()))
        if o==0: D,pk,far=match(E,F,ma,6.1); k=m4&(pk>.3)&(pk-far>.04); e=np.linalg.norm(D[k],axis=1)
    j=int(np.argmax(sc)); return dict(s=s,st=st,best=int(off[j]),at0=sc[14],top=sc[j],far=float(np.mean(sc[:3]+sc[-3:])),scan=np.round(sc,3).tolist(),median=float(np.median(e)),p90=float(np.percentile(e,90)),over2=float((e>2).mean()),cover=float(k.sum()/m4.sum()))
if __name__=='__main__':
    K=[(s,st) for s in sorted(REC,key=int) if s not in HELD for st in ('NN','YO','LEC') if file(s,st)]; R=[]
    if len(sys.argv)>1: K=[k for k in K if k[0] in sys.argv[1:]]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for r in ex.map(one,K):
            R.append(r); print(r['s'],r['st'],r.get('err') or 'best %+d: %.3f, at the place %.3f, far %.3f | error median %.2f 90 %% %.2f cover %.2f'%(r['best'],r['top'],r['at0'],r['far'],r['median'],r['p90'],r['cover']),flush=True)
    json.dump(R,open(B+'rev244/zscan%s.json'%('_part' if len(sys.argv)>1 else ''),'w'))
