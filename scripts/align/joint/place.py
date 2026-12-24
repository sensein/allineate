"""Place a slab without its photo: planes of all numbers come from the joint fit (nothing of the slab itself is used), then rotation, shift and in-plane affine
are searched on the MRI cut by that plane. The number is left open: planes of other numbers are tried too, and the best one should be the slab's own."""
import os; os.environ.setdefault('CUDA_VISIBLE_DEVICES','0'); from final import *; import own as OW; from gsearch import Vol,search,localnorm; from slab2photo import tmpl; from sgeom import slab_pose; import joint
dev=OW.dev; OW.VS=OW.mrivol(); g=OW.g; A0_,B0_=-62.,-55.; H_,W_=230,258             # block grid, 0.48 mm
ALL=[str(n) for n in range(1,180) if n not in (155,156,157)]
def allplanes(drop): 
    S=sorted(set(ALL)|set(FITALL),key=idx); return solve(O,S,CH,drop=[s for s in S if s not in FITALL or s in drop])[0]
def mri_slice(c):
    a,b=np.meshgrid(A0_+(np.arange(W_)+.5)*.48,B0_+(np.arange(H_)+.5)*.48); h=c[0]+c[1]*(a-REFA)/30+c[2]*(b-REFB)/30; r=np.stack([a,b,h],-1)@E; i=g(r)@OW.Ai[:3,:3].T+OW.Ai[:3,3]; q=(2*i/(g(OW.V.shape)-1)-1).flip(-1); x=torch.nn.functional.grid_sample(OW.VS[1],q[None,None],align_corners=True,padding_mode='border')[0,0,0].cpu().numpy(); x=np.exp(x); m=ndi.binary_opening(ndi.gaussian_filter(x,1)>18.3,iterations=2); return np.where(m,.35*localnorm(np.log(np.maximum(x,1)),m,5,.48),-1).astype(np.float32)
def refine(D,c,T,iters=(60,60,60)):
    """T: slab mm -> block (a, b), 2 x 3; plane c fixed"""
    k=OW.gk(2.0); I,w,xy,f=D; ce=(xy*w[...,None]).sum((0,1))/w.sum(); T=g(T); Et=g(E.T); d=torch.zeros(6,device=dev,requires_grad=True); s0=float(c[1]/30),float(c[2]/30); o=T[:,:2]@ce+T[:,2]
    def mk(d): A=T[:,:2]+d[:4].reshape(2,2)*.02; q=torch.cat([A,(o+d[4:]-A@ce)[:,None]],1); z=s0[0]*q[0]+s0[1]*q[1]; z=z+g([0,0,float(c[0]-s0[0]*REFA-s0[1]*REFB)]); return Et@torch.cat([q,z[None]],0)
    for lv,(lr,n) in enumerate(zip((.2,.08,.03),iters)):
        op=torch.optim.Adam([d],lr=lr)
        for _ in range(n): l=-OW.score(mk(d),D,lv,k)+.0004*(d[:4]**2).sum(); op.zero_grad(); l.backward(); op.step()
    with torch.no_grad(): return mk(d).cpu().numpy().astype(float),float(OW.score(mk(d),D,1,k))
def tryplane(f,D,l,m,c,rots,top=2):
    vol=Vol(torch.tensor(mri_slice(c)[None]+1,device=dev).reshape(1,H_//2,2,W_//2,2).mean((2,4))); ys,xs=np.nonzero(m); C=[]
    for sign in (1,-1):
        for r0 in range(0,len(rots),15): v,po=search(vol,tmpl(l,m,sign),rots[r0:r0+15],(.94,1.0,1.06),(0,)); C.append((float(v[0]),po[0].cpu().numpy().tolist()))
    C.sort(key=lambda q:-q[0]); R=[]
    for v,po in C[:top]:
        Q=slab_pose(po,(ys.mean(),xs.mean())); Qi=np.linalg.inv(np.vstack([Q,[0,0,1]]))[:2]; Qi=Qi@np.array([[1,0,0],[0,1,0],[0,0,1.]]); T=Qi.copy(); T[:,2]+=[A0_,B0_]; W,sc=refine(D,c,T); R.append((sc,W,v,po[2]))
    return max(R,key=lambda q:q[0])
def pat(f):                                 # pattern image at 0.48 mm, frame of the sheets
    I,m,xy,_=OW.sheets(f,(3,4,5)); l=I.mean(0)[:I.shape[1]//2*2,:I.shape[2]//2*2]; l=l.reshape(l.shape[0]//2,2,-1,2).mean((1,3)); mm=m[::2,::2][:l.shape[0],:l.shape[1]]; mm=ndi.binary_opening(mm,iterations=2); return l,mm,xy[0,0]-OW.PX/2
def angle(W): Mb=(E@W)[:2,:2]; return float(np.degrees(np.arctan2(Mb[1,0]-Mb[0,1],Mb[0,0]+Mb[1,1])))
def work(name,num,span):
    x=allplanes((name,)); out={}
    for f in sorted(glob.glob(B+f'joint/sheets/{name}_*.npz')):
        st=os.path.basename(f).split('_')[1]
        if (name,st) in [(s,'LEC') for s in ('34','36','38','72','73','105')]: continue
        l,m,o=pat(f)
        if m.sum()*.48**2<150: continue
        D=OW.prep(*OW.sheets(f)); D=(D[0],D[1],D[2]-g(o),D[3]); R={}
        for n in range(num-span,num+span+1):
            if str(n) not in x and n not in x: continue
            c=x[str(n)]; sc,W,v,rot=tryplane(f,D,l,m,c,list(range(0,360,6))); W=W.copy(); W[:,2]-=W[:,:2]@o; R[n]=(sc,W.tolist(),v,angle(W))
        b=max(R,key=lambda n:R[n][0]); out[st]=dict(best=b,profile={n:round(R[n][0],4) for n in R},at_own=R[num][0] if num in R else None,W_own=R[num][1] if num in R else None,W_best=R[b][1],angle_own=R[num][3] if num in R else None,angle_best=R[b][3]); print(name,st,'best number',b,'score %.3f'%R[b][0],'own %.3f'%(R[num][0] if num in R else np.nan),'median %.3f'%np.median([q[0] for q in R.values()]),'angle own %.0f best %.0f'%(R[num][3] if num in R else np.nan,R[b][3]),'near',[round(R[n][0],3) for n in range(num-3,num+4) if n in R],flush=True)
    return out
if __name__=='__main__':
    i,n=int(sys.argv[1]),int(sys.argv[2]); ctrl=['13','28','40','62','77','92','103','115','126','152','168','20']; exc=['6','8','9','50','57','65','68','81','104','108','178','179']; nop=['58','64','67','88']; h3=sorted({os.path.basename(f).split('_')[0] for f in glob.glob(B+'joint/sheets/h3-*')}); J=[(s,int(s),12) for s in ctrl+exc+nop]+[(s,int(s[3:]),8) for s in h3]
    R={}
    for name,num,span in J[i::n]:
        num=idx(name) if not name.startswith('h3') else num
        try: R[name]=work(name,num,span)
        except Exception as e: print(name,'ERR',type(e).__name__,str(e)[:200],flush=True)
        json.dump(R,open(B+f'joint/place_{i}.json','w'))
