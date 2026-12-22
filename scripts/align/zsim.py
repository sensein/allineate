from zflow import *; from concurrent.futures import ProcessPoolExecutor
D=json.load(open(B+'wt-align/docs/models/runs/alignment/transforms.json'))['sections']
def one(a):
    s,seed=a; rng=np.random.default_rng(seed*1000+int(s)); link=ST.Link(S.mri[s].matrix); w=4032*D[s]['mm_per_px'][0]; h=3024*D[s]['mm_per_px'][1]; X,Y=grid(min(w,125),min(h,85)); z=np.linspace(-.35,.35,7); m0=mri_stack(link,X,Y,z); m=np.all([tissue(x) for x in (m0[0],m0[3],m0[-1])],0)
    if m.sum()*PX**2<600: return None
    vm,wm=flow(m0,z,m); out=[s,seed]
    for mis,noise in ((.35,.15),(.7,.3),(1.0,.5)):
        for d in (1,-1):
            # slab: true tissue at offsets d*z (+ wrong position of the plane), displaced in the plane, sheared and warped with depth, other contrast, noise, light falling with depth
            U=rnd(X.shape,5.,mis,rng); W=rnd(X.shape,8.,.15,rng); sh=rng.normal(0,.1,2); off0=rng.normal(0,.3); sl=[]
            for q in z: P=U+(W+sh)*q; x=mri_stack(link,X+P[...,0],Y+P[...,1],[off0+d*q])[0]; t=np.clip((x-18)/25,0,None); x=(60+900*t**.7)*np.exp(.8*q); sl.append(np.maximum(x*(1+noise*ndi.gaussian_filter(rng.normal(size=x.shape),.7)/.4),1))
            sl=np.array(sl); ms=ndi.binary_erosion(m,iterations=int(mis/PX)); vs,ws=flow(sl,z,ms); out.append(stat(vs,ws,vm,wm)*d)
    return out
if __name__=='__main__':
    ss=[s for s in sorted(S.mri,key=int) if int(s)>=20 and int(s)<=165][::6]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex: R=[r for r in ex.map(one,[(s,k) for s in ss for k in (0,1)]) if r]
    A=np.array([r[2:] for r in R]); print(len(R),'simulated slabs from',len(ss),'sections; r x true sign (positive = right)')
    for i,n in enumerate(('misfit .35 mm, noise .15','misfit .7 mm, noise .3','misfit 1 mm, noise .5')): a=A[:,2*i:2*i+2].ravel(); print(f'  {n}: right in {(a>0).sum()} of {len(a)}, r median {np.median(a):.2f}, 5 % {np.percentile(a,5):.2f}, min {a.min():.2f}')
    json.dump(R,open(B+'data/zsim.json','w'))
