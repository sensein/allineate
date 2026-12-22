import json,numpy as np,zarr; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'
T=json.load(open(B+'data/transforms_all.json'))['sections']; good=json.load(open(B+'stack/verdict.json'))['passed']; V={s:np.asarray(zarr.open_group(B+f'stack/mitu01_{s}.ome.zarr',mode='r')['2'][0,0])>0 for s in ('NN','YO','LEC')}; t0=np.array([-94737.1435,-72597.5342,-33126.3925])/1000+.18; z,y,x=np.nonzero(V['NN']|V['YO']|V['LEC']); W=np.c_[t0[2]+x*.48,t0[1]+y*.48,t0[0]+z*.48]; M={s:V[s][z,y,x] for s in V}; bad=[]; D=[]
A={(r['sample'],r['stain']) for r in json.load(open(B+'stack/slabs.json')) if 'err' not in r}-{(s,'LEC') for s in ('34','36','38','72','73','105')}
for s in good:
    P=np.array(T[s]['mri']['matrix']); n=np.cross(P[:,0],P[:,1]); n/=np.linalg.norm(n); k=np.abs((W-P[:,2])@n)<.35
    for a,b in (('NN','YO'),('NN','LEC'),('YO','LEC')):
        if (s,a) in A and (s,b) in A: d=2*(M[a][k]&M[b][k]).sum()/(M[a][k].sum()+M[b][k].sum()); D.append(d); 
        else: continue
        if d<.85: bad.append((s,a,b,round(float(d),2)))
print(len(D),'pairs, median overlap %.2f, lowest %.2f'%(np.median(D),min(D)),bad)
