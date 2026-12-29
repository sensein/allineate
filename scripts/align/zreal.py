from zflow import *; import illumination_eval as EV,allineate.illumination as IL; from concurrent.futures import ProcessPoolExecutor
D=S.record['sections']
def one(a):
    s,st,ses=a
    try:
        L=EV.load(B+'data/evalcache3','sub-MITU01',s,st,session=ses); fld=IL.estimate(EV.strips_of(L),L[0]['scale']); L4=EV.load(B+'data/evalcache_l4c','sub-MITU01',s,st,level=4,session=ses)
    except (SystemExit,ValueError) as e: return dict(k=a,err=str(e)[:120])
    sp=np.array(L4[0]['scale']); mos=IL.stitch([fld.apply(i,q['vol'],sp) for i,q in enumerate(L4)],[q['tr'] for q in L4],sp); ls,lm=S.slab[s],S.mri[s]; w=4032*D[s]['mm_per_px'][0]; h=3024*D[s]['mm_per_px'][1]; X,Y=grid(min(w,125),min(h,85)); u=ls.forward(np.stack([X,Y],-1)); same=ses==D[s]['slab']['session']
    f=np.linspace(.15,.85,8); T=fld.record['thickness_um']/1000; ij=[u[...,1]*1000/sp[1]-.5,u[...,0]*1000/sp[2]-.5]; q=np.array([ndi.map_coordinates(IL.sheet(mos,fld,sp,float(x)),ij,order=1) for x in f]); tis=ndi.map_coordinates(fld.tissue.astype(float),[u[...,1]*1000/(sp[1]*2)-.5,u[...,0]*1000/(sp[2]*2)-.5],order=1)>.5
    z=np.linspace(-.35,.35,7); m0=mri_stack(lm,X,Y,z); m=np.all([tissue(x) for x in (m0[0],m0[3],m0[-1])],0)&tis&(q.min(0)>fld.background+8); vm,wm=flow(m0,z,m); vs,ws=flow(np.maximum(q-fld.background,1),(f-.5)*T,m); r=stat(vs,ws,vm,wm)
    # controls: the MRI displaced in the plane by 6 to 12 mm, and by quadrants
    c=[]
    for dx,dy in ((8,0),(-8,0),(0,8),(0,-8),(9,9),(-9,-9),(9,-9),(-9,9)): a_=int(dx/PX);b_=int(dy/PX); c.append(stat(vs,ws,np.roll(vm,(b_,a_),(0,1)),np.roll(wm,(b_,a_),(0,1))))
    H,W=m.shape; quad=[]
    ys,xs=np.nonzero(m); cy,cx=np.median(ys),np.median(xs); yy,xx=np.mgrid[:H,:W]
    for g in ((yy<cy)&(xx<cx),(yy<cy)&(xx>=cx),(yy>=cy)&(xx<cx),(yy>=cy)&(xx>=cx)): quad.append(stat(vs,ws*g,vm,wm*g))
    return dict(k=a,same_session=same,r=r,control=c,quad=quad,sd=[float(np.median(np.linalg.norm(vs[m],axis=1))),float(np.median(np.linalg.norm(vm[m],axis=1)))])
if __name__=='__main__':
    K=[]
    for s in ('37','60','73','99','128'):
        for f in sorted(glob.glob(B+f'sweep2/sub-MITU01_{s}_*.npz')):
            m=re.search(r'MITU01_[^_]+_([A-Z]+)_([^.]+)',f)
            if m[2]==D[s]['slab']['session']: K.append((s,m[1],m[2]))
    with ProcessPoolExecutor(5) as ex: R=list(ex.map(one,K))
    json.dump(R,open(B+'data/zreal.json','w'))
    for r in R: print(r['k'][:2],r.get('err') or f"r {r['r']:+.3f}  quadrants {[round(x,2) for x in r['quad']]}  displaced controls sd {np.std(r['control']):.3f} max {max(map(abs,r['control'])):.3f}  median shift per mm slab {r['sd'][0]:.2f} MRI {r['sd'][1]:.2f}")
