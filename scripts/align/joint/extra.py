from final import *
R={}; [R.update(json.load(open(f))) for f in sorted(glob.glob(B+'joint/place2_?.json'))]; T=json.load(open(B+'joint/transforms_joint.json')); S0=T['sections']; ALL=[str(n) for n in range(1,180) if n not in (155,156,157)]
x=solve(O,sorted(set(ALL)|set(FITALL),key=idx),CH,drop=[s for s in ALL if s not in FITALL])[0]; json.dump({k:v.tolist() for k,v in x.items()},open(B+'joint/planes_all.json','w'))
import re
def sec(name,st,num):
    r=R[name][st]; W=np.array(r['W'].get(str(num)) or r['W'][str(r['best'])]); W=put(W,x[str(num)]); f=glob.glob(B+f'joint/sheets/{name}_{st}_*.npz')[0]; ses=os.path.basename(f)[:-4].split('_')[-1]; o=S0[name]['slab']['origin_um'] if name in S0 else None
    if o is None:
        import glob as g_; e=np.load(g_.glob(B+f'data/evalcache2/sub-MITU01_ses-{ses}_{name}_{st}_1_L5.npz')[0]); o=np.sort(e['tr'],0)[0].tolist()
    return dict(mm_per_px=[.031,.031],mri=dict(matrix=W.tolist()),slab=dict(matrix=[[1,0,0],[0,1,0]],stain=st,session=ses,origin_um=o))
E_={s:sec(s,st,n) for s,st,n in (('58','NN',58),('64','YO',64),('57','NN',51),('81','NN',74))}
for s in ('68','104','178','50','108','65'): E_[s]={k:v for k,v in S0[s].items()}
T['sections']=E_; json.dump(T,open(B+'joint/transforms_extra.json','w')); print({s:np.round(np.linalg.svd(np.array(e['mri']['matrix'])[:,:2],compute_uv=False),2).tolist() for s,e in E_.items()})
