"""Do neighboring strips continue each other? In the band where two strips overlap, the shift along the strips (and in depth) that agrees best, from the stored
positions as repaired. Level 5."""
from common import *; sys.path[:0]=[B+'wt-follow/src',B+'wt-follow/scripts']; import illumination_eval as EV
def one(a):
    s,st=a
    try: L=EV.load(B+'data/evalcache2','sub-MITU01',s,st,session=REC[s]['slab']['session'])
    except (SystemExit,ValueError) as e: return s,st,str(e)[:80],[]
    L=sorted(L,key=lambda q:q['tr'][1]); out=[]
    for p,q in zip(L,L[1:]):
        sp=np.array(p['scale'],float); o=(np.array(q['tr'])-np.array(p['tr']))/sp; n=int(p['vol'].shape[1]-round(o[1])); 
        if n<4: out.append([p['chunk'],q['chunk'],None,None,None]); continue
        n=min(n,p['vol'].shape[1],q['vol'].shape[1]); A=np.log(p['vol'][:,-n:].astype(np.float32)+5); C=np.log(q['vol'][:,:n].astype(np.float32)+5); hp=lambda v:ndi.gaussian_filter(v,(1,1,1.5))-ndi.gaussian_filter(v,(3,0,25)); A,C=hp(A),hp(C); best=(-1,0,0); z0=int(round(o[0])); x0=int(round(o[2])); r0=-1; R=int(6000/sp[2])
        for dz in range(-4,5):
            for dx in range(-R,R+1,2):
                iz,ix=z0+dz,x0+dx; a0,c0=max(iz,0),max(-iz,0); lz=min(A.shape[0]-a0,C.shape[0]-c0); a1,c1=max(ix,0),max(-ix,0); lx=min(A.shape[2]-a1,C.shape[2]-c1)
                if lz<10 or lx<100: continue
                x=A[a0:a0+lz,::2,a1:a1+lx:3].ravel(); y=C[c0:c0+lz,::2,c1:c1+lx:3].ravel(); r=float(np.corrcoef(x,y)[0,1]); best=max(best,(r,dx,dz))
                if abs(dz)<=1 and abs(dx)<=2: r0=max(r0,r)
        out.append([p['chunk'],q['chunk'],round(best[1]*sp[2]/1000,2),round(best[0],2),round(r0,2)])
    return s,st,'',out
if __name__=='__main__':
    K=[(s,st) for s in sorted(REC,key=int) for st in ('NN','YO','LEC') if file(s,st)]; R=[]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for s,st,e,o in ex.map(one,K):
            R.append((s,st,o)); w=[q for q in o if q[2] is not None and abs(q[2])>.5 and q[3]>.4 and q[3]-q[4]>.08]
            if w or e or s=='110': print(s,st,e,'WEAK' if w else '',w or o,flush=True)
    json.dump(R,open(B+'rev244/seams.json','w'),default=float)
