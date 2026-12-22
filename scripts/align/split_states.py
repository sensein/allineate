import json,os,numpy as np; from scipy.spatial.transform import Rotation as Ro
import os; B=os.environ['ALIGN_DIR'].rstrip('/')+'/'; T=json.load(open(B+'data/transforms_all.json'))['sections']; os.makedirs(B+'stack/slab',exist_ok=True); n=0
for st in ('NN','YO','LEC'):
    s=json.load(open(B+f'stack/mitu01_{st}.json')); mri,ov,L=s['layers'][0],s['layers'][1],s['layers'][2:]; assert L; s['layers']=[mri,ov]; json.dump(s,open(B+f'stack/mitu01_{st}.json','w'))
    for l in L:
        k=l['name'].split()[1]; l.pop('archived',None); P=np.array(T[k]['mri']['matrix']); u,v=[P[:,i]/np.linalg.norm(P[:,i]) for i in (0,1)]; w=np.cross(u,v); w/=np.linalg.norm(w); v=np.cross(w,u); json.dump(dict(s,position=[*((P@[58,38,1])*1000),0],crossSectionOrientation=Ro.from_matrix(np.c_[u,v,w]).as_quat().tolist(),crossSectionScale=100,layout='xy',layers=[dict(mri,visible=False),dict(ov,visible=False),l]),open(B+f'stack/slab/{st}_{int(k):03d}.json','w')); n+=1
a={(r['sample'],r['stain']):r for r in json.load(open(B+'tmp/slabs_before.json')) if 'err' not in r}; b={(r['sample'],r['stain']):r for r in json.load(open(B+'stack/slabs.json')) if 'err' not in r}
print(n,'detail states; matrices that changed:',[(k,round(float(np.abs(np.array(a[k]['M'])@[4e4,3e4,b[k]['M'] and 2e3,1]-np.array(b[k]['M'])@[4e4,3e4,2e3,1]).max()/1000),2)) for k in b if not np.allclose(a[k]['M'],b[k]['M'],atol=1)],'thickest',sorted((round(r['thickness'],2),*k) for k,r in b.items())[-5:])
