"""Strips whose stored y is counted in voxels (regular place / voxel height) or carries the voxel height once too often (regular place x voxel height).
The regular place comes from the strip numbers of the other strips; each candidate is tested by its joins with the neighboring numbers."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *; import collections
hp=lambda v:(lambda l:ndi.gaussian_filter(l,(1,.7,1))-ndi.gaussian_filter(l,(5,8,15)))(np.log(np.maximum(v.astype(np.float32),1)+3))
def join(p,q,n,rx=2.0,sx=.082,wide=False):
    """best agreement of the end of p with the start of q; overlap n rows (+-3); returns r, shift x (vox), shift z, overlap"""
    best=(-1,0,0,n); R=int((9 if wide else rx)/sx)
    for m in range(max(3,n-3),min(n+4,p.shape[1]+1,q.shape[1]+1)):
        A,C=p[:,-m:],q[:,:m]
        for dz in range(-6,7,2):
            for dx in range(-R,R+1,3):
                z=min(A.shape[0]-max(dz,0),C.shape[0]-max(-dz,0)); x=min(A.shape[2]-max(dx,0),C.shape[2]-max(-dx,0))
                if z<8 or x<80: continue
                a=A[max(dz,0):max(dz,0)+z:2,::2,max(dx,0):max(dx,0)+x:3].ravel(); c=C[max(-dz,0):max(-dz,0)+z:2,::2,max(-dx,0):max(-dx,0)+x:3].ravel(); r=float(np.corrcoef(a,c)[0,1])
                if r>best[0]: best=(r,dx,dz,m)
    return best
def one(f):
    m=re.match(r'(sub-[^_]+)_ses-([^_]+)_([^_]+)_([^_]+)_(\w+)_L5',os.path.basename(f)); d=np.load(f); ch=np.array([int(re.sub(r'\D','',c)) for c in d['chunk']]); y=np.array(d['tr'][:,1],float); sc=np.median(d['scale'],0); vy=sc[1]/32; h=d['v0'].shape[1]*sc[1]; o=dict(sub=m[1],ses=m[2],s=m[3],st=m[4],run=m[5],vy=round(float(vy),3),chunks=ch.tolist(),y=np.round(y,1).tolist(),faults=[])
    if len(ch)<3: o['note']='fewer than 3 strips'; return o
    # line through the strips: most strips within 3 % of the strip height
    best=(0,None)
    for i in range(len(ch)):
        for j in range(len(ch)):
            if ch[j]<=ch[i]: continue
            b=(y[j]-y[i])/(ch[j]-ch[i])
            if not .6*h<abs(b)<=1.0*h: continue
            a=y[i]-b*ch[i]; k=np.abs(y-(a+b*ch))<.12*h
            if k.sum()>best[0]: best=(int(k.sum()),(a,b,k))
    if best[1] is None or best[0]<max(2,.4*len(ch)): o['note']='no regular spacing'; o['nominal']=bool(np.allclose(y,np.round((ch-ch.min())*.9*2048,1),atol=2.)); return o
    a,b,k=best[1]; q=np.polyfit(ch[k],y[k],1); b,a=float(q[0]),float(q[1]); o.update(pitch=round(b,1)); reg=a+b*ch; o['regular']=np.round(reg,1).tolist(); off=np.nonzero(np.abs(y-reg)>.15*h)[0]
    if not len(off): return o
    H={}; g=lambda i:H.setdefault(i,hp(d[f'v{i}'])); n=int(round((h-abs(b))/sc[1])); sx=sc[2]/1000; ix={int(c):i for i,c in enumerate(ch)}
    for i in off:
        e=dict(chunk=int(ch[i]),stored=round(float(y[i]),1),regular=round(float(reg[i]),1),ratio=round(float(reg[i]/y[i]),4) if abs(y[i])>1 else None); base=reg.min() if b>0 else a+b*ch.max()
        rel=reg[i]; e['kind']='voxels' if abs(y[i])>1 and abs(y[i]*vy-rel)<.12*h else 'twice' if abs(y[i]/vy-rel)<.12*h else 'nominal' if abs(y[i]-(ch[i]-1)*.9*2048)<3 else 'other'
        J=[]
        for c in (ch[i]-1,ch[i]+1):
            if c in ix:
                u,w=(ix[c],i) if (reg[ix[c]]<reg[i]) else (i,ix[c]); r=join(g(u),g(w),n,sx=sx); J.append((int(c),round(r[0],2),round(r[1]*sx,2),round((r[3]-n)*sc[1]/1000,2)))
        e['joins']=J
        # joins at the stored place, with whatever strip lies there
        S=[]
        for t in range(len(ch)):
            if t==i or t in off: continue
            u,w=(t,i) if y[t]<y[i] else (i,t); m_=int(round((h-abs(y[t]-y[i]))/sc[1]))
            if m_>=4: S.append((int(ch[t]),round(join(g(u),g(w),m_,sx=sx)[0],2)))
        e['joins_stored']=S; v=d[f'v{i}']; e['p999']=round(float(np.percentile(v[::2,::2,::2],99.9)),1); e['length']=round(float(v.shape[2]*sc[2]/1000),1); o['faults'].append(e)
    return o
if __name__=='__main__':
    K=sorted(glob.glob(B+'data/evalcache2/*_L5.npz')); R=[]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex:
        for o in ex.map(one,K):
            R.append(o)
            if o['faults'] or 'note' in o: print(o['sub'][4:],o['s'],o['st'],o['ses'][:8],'vy',o['vy'],o.get('note',''),'nominal' if o.get('nominal') else '',' ; '.join(f"{e['chunk']}: {e['stored']} -> {e['regular']} {e['kind']} joins {e['joins']} stored {e['joins_stored']} max {e['p999']}" for e in o['faults']),flush=True)
    json.dump(R,open(B+'v3/unitfault.json','w')); print(len(R),collections.Counter(e['kind'] for o in R for e in o['faults']))
