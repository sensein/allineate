"""Scale of each acquisition across against along the strips, with the mat of the photo as ruler (borders matched, no contrast), and from the free fit to the MRI."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *
FIX=json.load(open(B+'rev244/stain_affine.json')); PS={str(s):i for i,s in enumerate(np.load(B+'data/photo_templates.npz')['S'])}
def one(a):
    s,st=a; f=file(s,st); r=REC[s]; Q=np.array(r['slab']['matrix']); A,t=Q[:,:2],Q[:,2]; c=FIX.get(s,{}).get(st)
    if c: A,t=np.array(c['A'])@A,np.array(c['A'])@t+c['t']
    D=np.load(B+'data/photo_templates.npz'); i=PS[s]; L=D[f'L{i}'].astype(np.float32); m0=D[f'm{i}']; H,W=m0.shape; X,Y=np.meshgrid(np.arange(PX/2,W*.48,PX),np.arange(PX/2,H*.48,PX)); ij=[Y/.48-.5,X/.48-.5]; P=ndi.map_coordinates(L,ij,order=1); m=ndi.map_coordinates(m0.astype(np.float32),ij,order=1)>.5; E=edges(P,m); ma=ndi.binary_dilation(m,iterations=3)
    for rad in (5.,2.5,1.8,1.8):
        q,mm=sheet(f,X,Y,A,t); d,pk,far=match(E,edges(q,mm),ma,rad); k=m[::4,::4]&(pk>.35)&(pk-far>.03); x=np.stack([X[::4,::4],Y[::4,::4]],-1)[k]; v=d[k]
        if len(x)<60: return dict(s=s,st=st,err='too few')
        c0=x.mean(0); G=np.c_[np.ones(len(x)),(x-c0)/30]; w=np.ones(len(x))
        for _ in range(20): p=np.linalg.lstsq(G*w[:,None]**.5,v*w[:,None]**.5,rcond=None)[0]; e=np.linalg.norm(v-G@p,axis=1); sc=max(1.48*np.median(e),.2); w=1/(1+(e/sc)**2)**2
        dA=np.eye(2)+p[1:].T/30; dt=p[0]-p[1:].T@c0/30; t=A@dt+t; A=A@dA
    Ai=np.linalg.inv(A); sx,sy=np.linalg.norm(Ai[:,0]),np.linalg.norm(Ai[:,1]); return dict(s=s,st=st,along=float(sx),across=float(sy),ratio=float(sy/sx),resid=float(np.median(e)),n=int(len(x)))
if __name__=='__main__':
    K=[(s,st) for s in sorted(REC,key=int) for st in ('NN','YO','LEC') if file(s,st)]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex: R=list(ex.map(one,K))
    json.dump(R,open(B+'tsv/scale.json','w'))
