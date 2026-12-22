"""Second pass: the best place found for a slab is carried to the planes of the numbers around it and refined there, so that every number gets a fair chance."""
from place import *
if __name__=='__main__':
    R={}; [R.update(json.load(open(f))) for f in sorted(glob.glob(B+'joint/place_?.json'))]; out={}; i,n=int(sys.argv[1]),int(sys.argv[2])
    for name in sorted((k for k in R if not k.startswith('h3')),key=int)[i::n]:
        x=allplanes((name,)); out[name]={}
        starts=[]
        for st,r in R[name].items(): starts+=[(r['best'],r['W_best'])]+([(idx(name),r['W_own'])] if r['W_own'] else [])
        for st in R[name]:
            f=glob.glob(B+f'joint/sheets/{name}_{st}_*.npz')[0]; D=OW.prep(*OW.sheets(f)); prof={}; WW={}
            for b,W in starts:
                W=np.array(W); T=(E@W)[:2]; lo,hi=max(1,min(b,idx(name))-4),max(b,idx(name))+4
                for m in range(lo,hi+1):
                    if str(m) not in x: continue
                    w_,sc=refine(D,x[str(m)],T,(40,40,60))
                    if sc>prof.get(m,-1): prof[m]=sc; WW[m]=w_.tolist()
            k=sorted(prof); v=np.array([prof[q] for q in k]); j=int(v.argmax()); pos=k[j]
            if 0<j<len(k)-1 and k[j+1]-k[j-1]==2: a,b_,c_=v[j-1:j+2]; pos=k[j]+.5*(a-c_)/(a-2*b_+c_)
            far=[prof[q] for q in k if abs(q-k[j])>=4]; own_=idx(name); out[name][st]=dict(pos=float(pos),best=k[j],score=float(v[j]),at_own=prof.get(own_),far=float(np.median(far)) if far else None,profile={q:round(prof[q],4) for q in k},W={q:WW[q] for q in (k[j],own_) if q in WW},angle=angle(np.array(WW[k[j]]))); o=out[name][st]; print(name,st,'place %.1f score %.3f own %.3f far %s angle %.0f'%(o['pos'],o['score'],o['at_own'] or np.nan,None if o['far'] is None else round(o['far'],3),o['angle']),flush=True)
        json.dump(out,open(B+f'joint/place2_{i}.json','w'))
