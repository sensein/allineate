"""Order of two neighbors from their faces: if t lies behind s, the back of s looks like the front of t more than the back of t looks like the front of s."""
from pairs import *
from concurrent.futures import ProcessPoolExecutor
def one(a):
    s,t=a; M=[np.array(REC[x]['mri']['matrix']) for x in a]; Q=[np.array(REC[x]['slab']['matrix']) for x in a]; ab=grid_of(M); F=[files(x) for x in a]; o={}
    for k in ('NN','YO','LEC'):
        if k not in F[0] or k not in F[1]: continue
        try:
            A,C=[Sl(f[k],m,q,ab) for f,m,q in zip(F,M,Q)]; c=crop([A.m,C.m],None)
            for x in (A,C): x.I=x.I[(slice(None),*c)]; x.m=x.m[c]
            r=[]
            for X,Y in ((A,C),(C,A)): 
                v=[]
                for i,j in ((1,7),(2,6)): d,cc,m=register(X.I[i],Y.I[j],X.m,Y.m); v.append(float(cc[m].mean()))
                r.append(np.mean(v))
            o[k]=(r[0],r[1])
        except (ValueError,IndexError,np.linalg.LinAlgError): pass
    return s,t,o
if __name__=='__main__':
    so=sorted(REC,key=int); K=[(a,b) for i,a in enumerate(so) for b in so[i+1:i+4] if int(b)-int(a)<=2 or {a,b}<={'154','158','159','160','161'}]; R=[]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for s,t,o in ex.map(one,K): R.append((s,t,o)); print(s,t,{k:(round(a,3),round(b,3),'ok' if a>b else 'REVERSED') for k,(a,b) in o.items()},flush=True)
    json.dump(R,open(B+'joint/swap.json','w'))
    for n in (1,2,3,4): v=[a-b for s,t,o in R if int(t)-int(s)==n for a,b in o.values()]; print('number +%d: order right in %d of %d pairs and stains'%(n,sum(x>0 for x in v),len(v))) if v else None
