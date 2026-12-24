"""All four ways two neighbors' faces can touch (B = back face, F = front), for numbers up to 4 apart: agreement of the images after registration."""
from pairs import *; from concurrent.futures import ProcessPoolExecutor
def one(a):
    s,t=a; M=[np.array(REC[x]['mri']['matrix']) for x in a]; Q=[np.array(REC[x]['slab']['matrix']) for x in a]; F=[files(x) for x in a]; o={}
    for k in ('NN','LEC') if ('NN' in F[0] and 'NN' in F[1]) or ('LEC' in F[0] and 'LEC' in F[1]) else ('YO',):
        if k not in F[0] or k not in F[1]: continue
        try:
            ab=grid_of(M); A,C=[Sl(f[k],m,q,ab) for f,m,q in zip(F,M,Q)]; c=crop([A.m,C.m],None)
            for x in (A,C): x.I=x.I[(slice(None),*c)]; x.m=x.m[c]
            for nm,i,j in (('BF',1,7),('FB',7,1),('BB',1,1),('FF',7,7)): d,cc,m=register(A.I[i],C.I[j],A.m,C.m); o.setdefault(k,{})[nm]=float(cc[m].mean())
        except (ValueError,IndexError,np.linalg.LinAlgError) as e: o.setdefault(k,{})['err']=str(e)[:60]
    return s,t,o
if __name__=='__main__':
    i,n=int(sys.argv[1]),int(sys.argv[2]); so=sorted(REC,key=int); K=[(a,b) for q,a in enumerate(so) for b in so[q+1:q+6] if int(b)-int(a)<=5][i::n]; R=[]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for r in ex.map(one,K): R.append(r); json.dump(R,open(B+f'joint/faces_{i}.json','w'))
