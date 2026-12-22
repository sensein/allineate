"""Affine from the slab frame of the fitted stain to that of another stain of the same slab, from border directions (no use of contrast)."""
from common import *
def one(a):
    s,st=a; r=REC[s]['slab']['stain']; f0,f1=file(s,r),file(s,st)
    if f0 is None or f1 is None: return dict(s=s,st=st,err='no sheet')
    d=np.load(f0); H,W=d['tissue'].shape; X,Y=np.meshgrid(np.arange(PX/2,W*d['sp'][2],PX),np.arange(PX/2,H*d['sp'][1],PX)); q,m=sheet(f0,X,Y); E=edges(q,m); ma=ndi.binary_dilation(m,iterations=3); A,t=np.eye(2),np.zeros(2); hist=[]
    for rad in (7.2,2.9,1.8):
        q1,m1=sheet(f1,X,Y,A,t); D,pk,far=match(E,edges(q1,m1),ma,rad); k=(m[::4,::4]&(pk>.45)&(pk-far>.05)); x=np.stack([X[::4,::4],Y[::4,::4]],-1)[k]; v=D[k]; hist.append((float(np.median(np.linalg.norm(v,axis=1))) if k.any() else None,float(k.sum()/max(m[::4,::4].sum(),1))))
        if k.sum()<40: break
        c=x.mean(0); G=np.c_[np.ones(len(x)),(x-c)/30]; w=np.ones(len(x))
        for _ in range(20): p=np.linalg.lstsq(G*w[:,None]**.5,v*w[:,None]**.5,rcond=None)[0]; e=np.linalg.norm(v-G@p,axis=1); sc=max(1.48*np.median(e),.2); w=1/(1+(e/sc)**2)**2
        dA=np.eye(2)+p[1:].T/30; dt=p[0]-p[1:].T@c/30; t=A@dt+t; A=A@dA       # x -> x + d(x), then the old map
    q1,m1=sheet(f1,X,Y,A,t); D,pk,far=match(E,edges(q1,m1),ma,7.2); k=(m[::4,::4]&(pk>.45)&(pk-far>.05)); e=np.linalg.norm(D[k],axis=1)
    c=np.array([X[m],Y[m]]).T; mv=np.linalg.norm(c@A.T+t-c,axis=1)
    return dict(s=s,st=st,ref=r,A=A.tolist(),t=t.tolist(),scale_y=float(A[1,1]),before=hist[0][0],after=float(np.median(e)) if len(e) else None,over1=float((e>1).mean()) if len(e) else None,over1_before=None,cover=float(k.sum()/m[::4,::4].sum()),agree=float(np.median(pk[m[::4,::4]])),moves=float(np.median(mv)),moves_max=float(np.percentile(mv,98)),T=[float(np.load(f)['T']) for f in (f0,f1)])
if __name__=='__main__':
    K=[(s,st) for s in sorted(REC,key=int) for st in ('NN','YO','LEC') if s not in HELD and st!=REC[s]['slab']['stain'] and file(s,st)]; R=[]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for r in ex.map(one,K):
            R.append(r); json.dump(R,open(B+'rev244/stainfix.json','w')); print(r['s'],r['st'],r.get('err') or 'ref %s scale y %.3f x %.3f moves %.2f (max %.2f) mm; before %.2f after %.2f, >1 mm %.2f cover %.2f agree %.2f T %s'%(r['ref'],r['scale_y'],r['A'][0][0],r['moves'],r['moves_max'],r['before'],r['after'] or -1,r['over1'] or -1,r['cover'],r['agree'],np.round(r['T'],2)),flush=True)
