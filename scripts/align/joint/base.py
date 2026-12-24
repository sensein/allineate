"""Current planes in a common frame: height h(x,y) of each slab's plane along the shared normal m, as offset + tilt (deg) in two directions."""
import sys,json,numpy as np; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B]
from gsearch import photos
R=json.load(open(B+'data/transforms_all.json'))['sections']; V=json.load(open(B+'stack/verdict.json')); S=sorted(R,key=int); assert not {'155','156','157'}&set(S)
P={s:np.array(R[s]['mri']['matrix']) for s in S}; ph=dict(photos()); INFO={(r['sample'],r['stain']):r for r in json.load(open(B+'stack/slabs.json')) if 'err' not in r}
N=np.array([np.cross(P[s][:,0],P[s][:,1]) for s in S]); N/=np.linalg.norm(N,axis=1)[:,None]; m=np.median(N,0); m/=np.linalg.norm(m)
e1=np.array([1.,0,0])-m[0]*m; e1/=np.linalg.norm(e1); e2=np.cross(m,e1); E=np.stack([e1,e2,m]); np.savez(B+'joint/frame.npz',E=E)
rows=[]
for s in S:
    ys,xs=np.nonzero(ph[s]['mask']); q=np.c_[(xs+.5)*.48,(ys+.5)*.48,np.ones(len(xs))]@P[s].T@E.T; k=np.random.default_rng(0).permutation(len(q))[:3000]; q=q[k]; A=np.c_[np.ones(len(q)),q[:,:2]]; c=np.linalg.lstsq(A,q[:,2],rcond=None)[0]; cen=q.mean(0); T=[INFO[s,t]['thickness'] for t in('NN','YO','LEC') if (s,t) in INFO]; rows.append((int(s),cen[2],np.degrees(np.arctan(c[1])),np.degrees(np.arctan(c[2])),c[0],c[1],c[2],cen[0],cen[1],len(xs)*.48**2/100,np.median(T) if T else np.nan,R[s]['mri']['score']))
r=np.array(rows); np.save(B+'joint/base.npy',r); print('E',E.round(3).tolist())
bad=V['failed']; h0=r[:,4]
for i,x in enumerate(r): print('%4d%s h %7.2f  tilt %+5.1f %+5.1f  cen %6.1f %6.1f area %5.1f cm2  T %.2f score %.2f'%(x[0],'*' if str(int(x[0])) in bad else ' ',x[1],x[2],x[3],x[7],x[8],x[9],x[10],x[11]))
print('tilt sd',r[:,2:4].std(0),'robust',1.48*np.median(abs(r[:,2:4]-np.median(r[:,2:4],0)),0))
