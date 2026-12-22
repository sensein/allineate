"""transforms of all photographed samples in the format of transforms.json (issue #234/#239)"""
import sys; sys.argv=['x']; exec(open(__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/pack.py').read().split("for s in five:")[0]); five_=five
out0=json.load(open(B+'wt-align/docs/models/runs/alignment/transforms.json')); import os; f25=lambda s:.25/(2/float(per[s])); n=0
for f in sorted(glob.glob(B+'data/all/*.json')):
    r=json.load(open(f)); s=r['sample']; g_=B+f'data/refit/{s}.json'
    if os.path.exists(g_): f=g_; r=json.load(open(f))
    z=np.load(f.replace('.json','.npz')); m=re.search(r'MITU01_[^_]+_([A-Z]+)_([^.]+)',r['file'],re.I); e=out0['sections'][s]; 
    if s in five_: e['qc']=dict(flags=[],stain=r['stain']); continue                                       # the five keep their published transforms
    e['mm_per_px']=[.25*int(4032/f25(s))/4032,.25*int(3024/f25(s))/3024]; e['mri'].update(matrix=r['mri']['matrix'],displacement=disp(z['mri'].astype(float))); L=EV.load(B+'data/evalcache2','sub-MITU01',s,m[1],session=m[2]); tr=np.array([x['tr'] for x in L]); e['slab']=dict(matrix=r['slab']['matrix'],displacement=disp(z['slab'].astype(float)),stain=m[1],session=m[2],run='1',origin_um=np.round(tr.min(0),4).tolist(),voxel_um=np.round(np.array(L[0]['scale'])/32,6).tolist(),strips=[dict(chunk=x['chunk'],asset=x['asset'],translation_um=np.round(x['tr'],4).tolist()) for x in L],positions=L[0]['note']); e['qc']=dict(flags=r['flags'],contrast=r['contrast'],outline_dice=r['slab']['outline_dice'],scales=r['slab']['scales'],search=r['search_score']); n+=1
json.dump(out0,open(B+'data/transforms_all.json','w')); print(n,'added')
