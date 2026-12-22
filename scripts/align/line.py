import numpy as np,sys
import os; B=os.environ['ALIGN_DIR'].rstrip('/')+'/'; rng=np.random.default_rng(0)
def line(C,s,ks=np.arange(-1.6,1.61,.05),win=2):
    """best sum over photos of the score within +-win of a line position a + k (s-90)"""
    C=C-np.median(C,1,keepdims=True); from scipy.ndimage import maximum_filter1d; D=maximum_filter1d(C,2*win+1,axis=1); n=D.shape[1]; best=(-9,)
    for k in ks:
        o=np.round(k*(s-90)).astype(int); a=np.arange(-60,n+60); ix=a[:,None]+o[None]; ok=(ix>=0)&(ix<n); v=np.where(ok,D[np.arange(len(s))[None],np.clip(ix,0,n-1)],0).mean(1); j=v.argmax(); best=max(best,(float(v[j]),float(k),int(a[j])))
    return best
if __name__=='__main__':
  d=np.load(B+(sys.argv[1] if len(sys.argv)>1 else 'data/tiltscan.npz')); S=d['S'].astype(int); keys=[k for k in d.files if k!='S']
  R=sorted(((*line(d[k],S),k) for k in keys),reverse=True)
  for r in R[:12]: print('mean gain on line %.4f  steps per sample %.2f (= %.2f mm)  position at 90: %d  tilt %s'%(r[0],r[1],r[1]*.96,r[2],r[3]))
  k=R[0][3]; null=[line(d[k],rng.permutation(S))[0] for _ in range(60)]; print('null, shuffled sample numbers at the best tilt: mean %.4f max %.4f'%(np.mean(null),max(null)))
  C=d[k]; pos=C.argmax(1); pr=R[0][2]+R[0][1]*(S-90); print('within 4 steps of the line without using it:',int((np.abs(pos-pr)<=4).sum()),'of',len(S)); print([(int(s),int(p),int(round(q))) for s,p,q in zip(S,pos,pr)])
