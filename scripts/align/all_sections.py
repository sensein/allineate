"""Slab to photo and the diffeomorphic step for all photographed samples of MITU01, with the settings fixed on the five sections of PR #237
(mutual information affine; FireANTs local cross-correlation, kernel 15, smoothing 6/2). Nothing is tuned here. --plan lists the work and stops.
Held out and refused: samples 155 to 157. Restart-safe: finished samples are skipped."""
import sys,json,os,re,glob; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B]; OUT=B+'data/all/'; HELD={'155','156','157'}
def plan():
    A=json.load(open(B+'data/affine.json')); P={}
    for s in sorted(A,key=int):
        assert s not in HELD; f={}
        for st in ('NN','YO','LEC','NPY'):
            for d in ('sweep2/','data/center_extra/'):
                for q in sorted(glob.glob(B+f'{d}sub-MITU01_{s}_{st}_*.npz')): f.setdefault(st,[]).append(q)
        P[s]=f
    return P
if __name__=='__main__':
    P=plan(); todo=[s for s in P if not os.path.exists(OUT+s+'.json')]; none=[s for s in P if not P[s]]
    print(len(P),'samples,',len(todo),'to do; without a center surface:',none,'; candidate slabs:',sum(len(v) for f in P.values() for v in f.values()))
    if '--plan' in sys.argv: sys.exit()
    from five import *; from gsearch import Vol,search,template; from slab2photo import slab,tmpl; os.makedirs(OUT,exist_ok=True)
    for s in todo:
        if not P[s]: continue
        p48=photo(s,out=.48); t=np.where(p48['mask'],-.35*localnorm(p48['L'],p48['mask'],5,.48),-1)+1; a,b=[q//2*2 for q in t.shape]; vol=Vol(g(t[:a,:b].reshape(a//2,2,b//2,2).mean((1,3)))[None]); best=None; tried=[]
        for st,fs in P[s].items():
            for f in fs:
                l,m=slab(f)
                if m.sum()*.48**2<200: continue
                for sign in (1,-1):                                                    # gray matter bright or dark
                    v,po=search(vol,tmpl(l,m,sign),range(0,360,8),(.94,1.0,1.06),(0,)); ys,xs=np.nonzero(m); r=(float(v[0]),st,f,sign,po[0].cpu().numpy().tolist(),(ys.mean(),xs.mean())); tried.append((st,sign,round(r[0],3),r[4][2])); best=r if best is None or r[0]>best[0] else best
        if best is None: print(s,'no slab with tissue'); continue
        sc,st,f,sign,pose,cen=best; Q=slab_pose(pose,cen); p=photo(s,out=PX); h,w=p['L'].shape; Fm=p['mask']; F=norm_img(-p['L'],Fm); rec=dict(sample=s,stain=st,file=os.path.basename(f),contrast=sign,search_score=sc,tried=tried)
        x,b0,lev=slab_at(f,Q,h,w); Mm=fg_slab(x,b0,lev); A,t,_=fit2d(F,norm_img(np.log(np.maximum(x-b0,1)),Mm),Fm,Mm,'mi'); Q1=np.c_[Q[:,:2]@A,Q[:,:2]@t+Q[:,2]]; x,b0,lev=slab_at(f,Q1,h,w); Ms=fg_slab(x,b0,lev); xm=mri_at(AF[int(s)],h,w); Mr=fg_mri(xm); keep={}
        for link,M,mk,mat in (('slab',norm_img(np.log(np.maximum(x-b0,1)),Ms,sign),Ms,Q1),('mri',norm_img(np.log(np.maximum(xm,1)),Mr),Mr,AF[int(s)])):
            G=deform(F,M,(6.,2.),15); J=jac(G)[Fm]; near=ndi.binary_dilation(Fm,iterations=8); w0=ndi.map_coordinates(mk.astype(float),[G[1],G[0]],order=1)>.5; dice=lambda q:float(2*(q&Fm).sum()/((q&near).sum()+Fm.sum())); rec[link]=dict(matrix=mat.tolist(),jacobian=[float(J.min()),float(J.max())],folded=float((J<=0).mean()),outline_dice=[dice(mk),dice(w0)],scales=np.linalg.svd(np.array(mat)[:,:2],compute_uv=False).tolist()); keep[link]=G.astype(np.float32)
        rec['flags']=[k for k,c in dict(folded=max(rec['slab']['folded'],rec['mri']['folded'])>0,poor_outline=min(rec['slab']['outline_dice'][1],rec['mri']['outline_dice'][1])<.85,odd_scale=not all(.88<q<1.14 for q in rec['slab']['scales']),turned=min(abs(pose[2]-180),360)>60).items() if c]
        np.savez_compressed(OUT+s+'.npz',**keep); json.dump(rec,open(OUT+s+'.json','w')); print(s,st,sign,'search %.2f'%sc,'outline',[round(q,2) for q in rec['slab']['outline_dice']+rec['mri']['outline_dice']],rec['flags'],flush=True)
