from joint import *; import itertools,sys; from concurrent.futures import ProcessPoolExecutor
O=own(); [O[q].pop('slab',None) for q in ('57','81')];
SWAPPED=(('150','151'),('165','166'))                          # these slabs show each other's section (place in the MRI, photo and face-to-face distance agree): their own planes belong to the other number
for a_,b_ in SWAPPED: O[a_]['slab'],O[b_]['slab']=O[b_]['slab'],O[a_]['slab']
IN=[s for s in PASS if s!='81']; rng=np.random.default_rng(239); HELD=sorted(rng.choice(IN,18,replace=False).tolist(),key=int); TR=[s for s in IN if s not in HELD]; M={s:plane(P0[s],s=s)[1] for s in REC}; C={s:consensus(O,s) for s in REC}
FIT=[s for s in REC if s not in ('6','8','9','65','178','179') or s in IN]         # weak end pieces do not steer the fit
folds=np.random.default_rng(1).permutation(len(TR))%6
def run(hp):
    e=[]
    for f in range(6):
        d=[s for s,k in zip(TR,folds) if k==f]+HELD; x,_,_,_=solve(O,[s for s in FIT],hp,drop=d); e+=[dist(x[s],C[s],s,M[s]) for s in d if s not in HELD]
    return e
def mk(st,b,ds,sl=1.): return dict(HP0,step=st,bend=(b,b*.6),dspace=ds,slab=tuple(np.array(HP0['slab'])*sl))
if __name__=='__main__':
    print('held out',HELD); G=list(itertools.product((.03,.06,.1,.15),(.03,.06,.1,.15,.25),(.002,.005,.015),(1.,3.)))
    with ProcessPoolExecutor(16) as ex: R=list(ex.map(run,[mk(*g) for g in G]))
    for v,g in sorted((np.mean(np.minimum(e,1.5)),g,) for e,g in zip(R,G))[:8]+sorted((np.mean(np.minimum(e,1.5)),g,) for e,g in zip(R,G))[-3:]: print('step %.2f bend %.2f space %.3f slab noise x%.0f'%g,'mean (cut at 1.5) %.3f'%v,'median %.3f'%np.median(R[G.index(g)]))
    it=[dist(interp(dict((k,dict(q,c=C[k])) for k,q in O.items()),TR,s,'old'),C[s],s,M[s]) for s in TR]; print('reference, neighbors\' old planes: mean cut %.3f median %.3f'%(np.mean(np.minimum(it,1.5)),np.median(it))); nf=[dist(O[s]['old'],O[s]['slab'],s,M[s]) for s in TR if 'slab' in O[s]]; print('photo plane against slab plane of the same slab: median %.3f'%np.median(nf),' photo by two methods %.3f'%np.median([dist(O[s]['old'],O[s]['photo'],s,M[s]) for s in TR]))
