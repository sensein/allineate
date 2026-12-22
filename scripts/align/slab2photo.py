from gsearch import *
st=sys.argv[1] if len(sys.argv)>1 else "NN"
def slab(f,out=.48):
    d=np.load(f); x,t,sp=d['cor'],d['tissue'],d['sp']; b=float(d['b']); l=np.log(np.maximum(x-b,1)); z=[sp[1]/1000/out,sp[2]/1000/out]; s=[.5/q for q in z]; l=ndi.zoom(ndi.gaussian_filter(l,[max(0,q-.3) for q in s]),z,order=1); lev=np.median(np.log(np.maximum(x[t]-b,1))); m=ndi.gaussian_filter(l,1)>lev-1.2; m=ndi.binary_opening(m,iterations=2); lab,n=ndi.label(m); sz=ndi.sum(m,lab,range(1,n+1)); m=ndi.binary_fill_holes(np.isin(lab,1+np.nonzero(sz>30/out**2)[0])) & (ndi.gaussian_filter(l,1)>lev-1.8); return l,m
def tmpl(l,m,sign=1):
    t=np.where(m,sign*.35*localnorm(l,m,5,.48),-1).astype(np.float32); md=ndi.binary_dilation(m,iterations=4).astype(np.float32); ys,xs=np.nonzero(m); return torch.tensor(t+1,device=dev),torch.tensor(md,device=dev),(ys.mean(),xs.mean())
if __name__=='__main__':
    P=photos(); H=max(p['L'].shape[0] for _,p in P)//2+1; Wd=max(p['L'].shape[1] for _,p in P)//2+1; W=np.zeros((len(P),H,Wd),np.float32)
    for i,(s,p) in enumerate(P):
        t=np.where(p['mask'],-.35*localnorm(p['L'],p['mask'],5,.48),-1)+1; a,b=[q//2*2 for q in t.shape]; t=t[:a,:b].reshape(a//2,2,b//2,2).mean((1,3)); W[i,:t.shape[0],:t.shape[1]]=t
    vol=Vol(torch.tensor(W,device=dev)); S=[s for s,_ in P]; R=[]
    for f in sorted(glob.glob(B+f'sweep2/sub-MITU01_*_{st}_*.npz'),key=lambda f:int(re.search(r'MITU01_(\d+)',f)[1])):
        s=re.search(r'MITU01_([^_]+)_',f)[1]
        try: l,m=slab(f)
        except Exception as e: print(s,e); continue
        if m.sum()*.48**2<200: print(s,'no tissue'); continue
        b,p=search(vol,tmpl(l,m),range(0,360,8),(.94,1.0,1.06),(0,1)); b=b.cpu().numpy(); p=p.cpu().numpy(); k=int(b.argmax()); o=np.argsort(-b); own=S.index(s) if s in S else None
        r=dict(sample=s,file=f,best=S[k],score=float(b[k]),second=float(b[o[1]]),own=None if own is None else float(b[own]),rank=None if own is None else int((b>b[own]).sum())+1,pose=(p[own] if own is not None else p[k]).tolist()); R.append(r); print({a:(round(v,3) if isinstance(v,float) else v) for a,v in r.items() if a not in('file',)},flush=True)
    json.dump(R,open(B+f'data/s2p_{st}.json','w')); q=[r for r in R if r['own'] is not None]; print(st,'own photo first:',sum(r['rank']==1 for r in q),'of',len(q),'; within 3 numbers:',sum(abs(int(r['best'])-int(re.sub('R.*','',r['sample'])))<=3 for r in q))
