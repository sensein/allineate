"""Joint fit with the chosen settings; breaks; held-out fifth; in-plane refit on the fixed planes; numbers before and after."""
from cv import *; import affine as AF,torch
CH=mk(.03,.25,.005,1.); FITALL=FIT
def put(P,c):
    """same place in the block's two in-plane directions, height from the plane c"""
    Mb=E@P; h=np.array([c[0]-c[1]/30*REFA-c[2]/30*REFB,c[1]/30,c[2]/30]); Mb=Mb.copy(); Mb[2]=h[1]*Mb[0]+h[2]*Mb[1]; Mb[2,2]+=h[0]; return E.T@Mb
V3=None
def inplane(a):
    """2 x 3 in-plane part against the MRI (photo pattern score of affine.py), plane fixed, small pull to the start"""
    global V3
    s,P=a; AF.dev='cpu'; torch.set_num_threads(1)
    if V3 is None: X=AF.vol48(); V3=[torch.tensor(ndi.gaussian_filter(X,q) if q else X)[None,None] for q in (2,1,0)]
    p=PH[s]; t=np.where(p['mask'],-.35*AF.localnorm(p['L'],p['mask'],5,.48),-1).astype(np.float32); ys,xs=np.nonzero(ndi.binary_dilation(p['mask'],iterations=4)); xy=torch.tensor(np.stack([(xs+.5)*.48,(ys+.5)*.48],1),dtype=torch.float32); c=xy.mean(0); Ai=torch.tensor(np.linalg.inv(AF.AFF48),dtype=torch.float32); Mb=torch.tensor(E@P,dtype=torch.float32); Et=torch.tensor(E.T,dtype=torch.float32); n=np.cross(P[:,0],P[:,1]); sl=torch.tensor((E@P)[2,:2]@np.linalg.inv((E@P)[:2,:2]),dtype=torch.float32); h0=Mb[2,2]-sl@Mb[:2,2]; d=torch.zeros(6,requires_grad=True)
    def mkP(): A=Mb[:2,:2]+d[:4].reshape(2,2)*.02; o=Mb[:2,:2]@c+Mb[:2,2]+d[4:]; b=o-A@c; q=torch.cat([A,b[:,None]],1); z=sl@q; z=torch.cat([z[:2],(z[2]+h0)[None]]); return Et@torch.cat([q,z[None]],0)
    for lv,(q,lr,n) in enumerate(((2,.08,60),(1,.04,60),(0,.02,80))):
        T=torch.tensor(ndi.gaussian_filter(t,q)[ys,xs] if q else t[ys,xs]); T=T-T.mean(); op=torch.optim.Adam([d],lr=lr)
        for _ in range(n): b=AF.sample(V3[lv],Ai,mkP(),xy); b=b-b.mean(); l=-(T*b).sum()/(T.norm()*b.norm()+1e-6)+.002*(d**2).sum(); op.zero_grad(); l.backward(); op.step()
    return s,mkP().detach().numpy().astype(float)
def planes(drop=(),breaks=(),hinge=True): return solve(O,FITALL,CH,drop=drop,breaks=breaks,hinge=hinge)
if __name__=='__main__':
    import joint
    x,cov,sp,L0=planes()
    F_=sorted(FITALL,key=idx); g=[]
    for a,b in zip(F_,F_[1:]): _,_,_,L=planes(breaks=[(a,b)]); g.append((L0-L,a,b))
    print('gain of a free tilt step (half log-likelihood; 2 numbers, chance level for one of %d gaps about 6):'%len(g),[(round(v,1),a,b) for v,a,b in sorted(g,reverse=True)[:5]])
    # held-out fifth
    xh,_,_,_=planes(drop=HELD); C_=dict((k,dict(q,c=C[k])) for k,q in O.items()); rest=[s for s in IN if s not in HELD]
    e=np.array([dist(xh[s],C[s],s,M[s]) for s in HELD]); r=np.array([dist(interp(C_,rest,s,'old'),C[s],s,M[s]) for s in HELD]); own_=np.array([dist(O[s]['old'],C[s],s,M[s]) for s in HELD]); nf=np.array([dist(O[s]['photo'],O[s]['slab'],s,M[s]) for s in HELD if 'slab' in O[s]])
    print('HELD-OUT 18: joint prediction from neighbors, distance from own measured plane: median %.2f mean %.2f max %.2f | reference (old planes of the 2 neighbors) median %.2f mean %.2f max %.2f | better in %d of 18 | old own fit to own measured plane %.2f | photo against slab %.2f'%(np.median(e),e.mean(),e.max(),np.median(r),r.mean(),r.max(),(e<r).sum(),np.median(own_),np.median(nf))); print('   per slab',[(s,round(a,2),round(b,2)) for s,a,b in zip(HELD,e,r)])
    for src in ('old','photo','slab'): 
        ss=[s for s in HELD if src in O[s]]; print('   against',src,'alone: joint %.2f, reference %.2f'%(np.median([dist(xh[s],O[s][src],s,M[s]) for s in ss]),np.median([dist(interp(C_,rest,s,'old'),O[s][src],s,M[s]) for s in ss])))
    P1={s:put(P0[s],x[s]) for s in x}; 
    with ProcessPoolExecutor(16) as ex: P2=dict(ex.map(inplane,list(P1.items())))
    out=dict(P={s:P2[s].tolist() for s in P2},coef={s:x[s].tolist() for s in x},sd={s:np.sqrt(np.diag(cov[s])).tolist() for s in x},spacing=sp,held=HELD,settings=CH); json.dump(out,open(B+'joint/result.json','w'),default=float)
    mv=[dist(x[s],O[s]['old'],s,M[s]) for s in IN]; print('planes moved: median %.2f max %.2f mm'%(np.median(mv),max(mv)),[(s,round(v,2)) for v,s in sorted(zip(mv,IN),reverse=True)[:8]])
    s0,s1=mri_score(P0,IN),mri_score(P2,IN); 
    for tag,P,sc in (('BEFORE',P0,s0),('AFTER',P2,s1)):
        # order in space for the numbers, so that a swapped pair is not counted twice: rename 158/159 after the fit only
        q=dict(P); 
        r=stack(q,IN); print(tag,{k:(round(float(v),2) if np.isscalar(v) else np.round(v,2).tolist()) for k,v in r.items() if k!='worst'},'worst',r['worst'][:5]); print('   blind points',{k:(v if not isinstance(v,dict) else {a:round(b,2) for a,b in v.items()}) for k,v in blind(P).items()}); print('   MRI score median %.3f mean %.3f'%(np.median(list(sc.values())),np.mean(list(sc.values()))))
    print('score change: median %+.3f, worst'%np.median([s1[s]-s0[s] for s in IN]),[(s,round(s1[s]-s0[s],3)) for s in sorted(IN,key=lambda s:s1[s]-s0[s])[:6]])
