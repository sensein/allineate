"""The numbers of CRITERIA.md for a set of planes {sample: photo mm -> scanner mm (3 x 3)}."""
import sys,json; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B,B+'joint']; import numpy as np
from gsearch import photos; ndi=__import__('scipy.ndimage',fromlist=['x'])
E=np.load(B+'joint/frame.npz')['E']; REC=json.load(open(B+'data/transforms_all.json'))['sections']; PASS=json.load(open(B+'stack/verdict.json'))['passed']; SP=.953; PH=dict(photos()); GR=.5; A0=np.arange(-70,70,GR); AA,BB=np.meshgrid(A0,A0)
P0={s:np.array(REC[s]['mri']['matrix']) for s in REC}; Q0={s:np.array(REC[s]['slab']['matrix']) for s in REC}
def plane(P,mask=None,s=None):
    """height a + b*x + c*y over the block frame, tissue mask on its grid"""
    Mb=E@P; Bi=np.linalg.inv(Mb[:2,:2]); sl=Mb[2,:2]@Bi; c=np.r_[Mb[2,2]-sl@Mb[:2,2],sl]
    x=(AA-Mb[0,2])*Bi[0,0]+(BB-Mb[1,2])*Bi[0,1]; y=(AA-Mb[0,2])*Bi[1,0]+(BB-Mb[1,2])*Bi[1,1]; return c,ndi.map_coordinates((PH[s]['mask'] if mask is None else mask).astype(np.float32),[y/.48-.5,x/.48-.5],order=1)>.5
def H(c): return c[0]+c[1]*AA+c[2]*BB
NUM={'158':159,'159':158}; num=lambda s:NUM.get(s,int(s))
def stack(PP,S,Tm=None,masks=None):
    S=sorted(S,key=num); pl={s:plane(PP[s],s=s,mask=(masks or {}).get(s)) for s in S}; ov=gp=ov3=0; worst=[]; dt=[]; vol=sum(pl[s][1].sum() for s in S)*GR**2*SP; T=lambda s:SP if Tm is None else Tm[s]; deep=[]; ovc=0
    for i,s in enumerate(S):
        for t in S[i+1:]:
            n=num(t)-num(s)
            if n>3: break
            m=pl[s][1]&pl[t][1]
            if not m.any(): continue
            d=(H(pl[t][0])-H(pl[s][0]))[m]-(T(s)+T(t))/2; o=np.maximum(-d,0); v=o.sum()*GR**2; ov3+=v; f=float((o>.25).mean()); worst.append((v,f,float(o.max()),s,t))
            if n==1: ovc+=v; gp+=np.maximum(d,0).sum()*GR**2; dt.append([np.degrees(pl[t][0][1]-pl[s][0][1]),np.degrees(pl[t][0][2]-pl[s][0][2])])
    dt=np.array(dt); worst.sort(reverse=True); th=np.array([[np.degrees(pl[s][0][1]),np.degrees(pl[s][0][2])] for s in S])
    return dict(volume_cm3=vol/1000,overlap_consecutive_mm3=ovc,overlap_3_mm3=ov3,overlap_pct=100*ov3/vol,pairs_over=int(sum(w[1]>.01 for w in worst)),pairs=len(worst),max_mm=max(w[2] for w in worst),gap_mm3=gp,tilt_step_sd=dt.std(0).tolist(),tilt_step_max=float(np.abs(dt).max()),worst=[(w[3],w[4],round(w[0]),round(w[1],2),round(w[2],2)) for w in worst[:8]])
def rmsd(P,Pr,s): a,m=plane(P,s=s); b,_=plane(Pr,s=s); return float(np.sqrt(((H(a)-H(b))[m]**2).mean()))
def blind(PP,QQ=None):
    from blind_read import RD; K=json.load(open(B+'data/blind_key.json')); r=[]; ph_=[]
    for s,i,n,a,m,l in RD:
        k=str(s); p=np.array(a)+K[f'{s},{i},0']; P=PP[k]; Q=(QQ or Q0)[k]
        if m is None: continue
        mr=P0[k]@np.r_[np.array(m)+K[f'{s},{i},1'],1]; nn=np.cross(P[:,0],P[:,1]); nn/=np.linalg.norm(nn); ip=lambda e:float(np.linalg.norm(e-(e@nn)*nn)); ph_.append((k,ip(P@np.r_[p,1]-mr)))
        if l is not None: ls=Q0[k]@np.r_[np.array(l)+K[f'{s},{i},2'],1]; x=np.linalg.solve(Q[:,:2],ls-Q[:,2]); e=P@np.r_[x,1]-mr; r.append((k,ip(e),float(e@nn)))
    f=lambda v:dict(n=len(v),median=float(np.median(v)),p90=float(np.percentile(v,90)),max=float(max(v)),mean=float(np.mean(v))); return dict(slab_to_mri=f([x[1] for x in r]),photo_to_mri=f([x[1] for x in ph_]),off_plane_median=float(np.median([abs(x[2]) for x in r])),by_section={s:round(float(np.median([x[1] for x in r if x[0]==s])),2) for s in ('37','60','73','99','128')})
_V=None
def mri_score(PP,S):
    global _V; import affine as AF,torch
    if _V is None: _V=torch.tensor(AF.vol48())[None,None]
    AF.dev='cpu'; Ai=torch.tensor(np.linalg.inv(AF.AFF48),dtype=torch.float32); out={}
    for s in S:
        p=PH[s]; t=np.where(p['mask'],-.35*AF.localnorm(p['L'],p['mask'],5,.48),-1).astype(np.float32); ys,xs=np.nonzero(ndi.binary_dilation(p['mask'],iterations=4)); xy=torch.tensor(np.stack([(xs+.5)*.48,(ys+.5)*.48],1),dtype=torch.float32); a=torch.tensor(t[ys,xs]); b=AF.sample(_V,Ai,torch.tensor(PP[s],dtype=torch.float32),xy); a=a-a.mean(); b=b-b.mean(); out[s]=float((a*b).sum()/(a.norm()*b.norm()))
    return out
if __name__=='__main__':
    Tm={s:SP*float(np.median([r['thickness'] for r in json.load(open(B+'stack/slabs.json')) if r['sample']==s and 'err' not in r]))/1.01 for s in PASS}; r=dict(stack=stack(P0,PASS),own_thickness=stack(P0,PASS,Tm),blind=blind(P0)); r['score']=mri_score(P0,PASS); json.dump(r,open(B+'joint/before.json','w'),indent=1); sc=r.pop('score'); print(json.dumps(r,indent=1)); print('score median',np.median(list(sc.values())))
