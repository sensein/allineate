"""Public transforms from the joint fit: every photo on its plane; slabs that show another section get their own matrix, found on the plane of that number."""
from place import *; import final
KEEP_W={'57':('NN',51),'81':('NN',74),'58':('NN',58),'64':('YO',64)}; SW={'150':'151','151':'150','165':'166','166':'165'}
R=json.load(open(B+'joint/result.json')); x=allplanes(()); json.dump({k:v.tolist() for k,v in x.items()},open(B+'joint/planes_all.json','w')); J=json.load(open(B+'data/transforms_all.json')); S_=J['sections']; old=json.load(open(B+'data/transforms_all.json'))['sections']
for s,P in R['P'].items(): S_[s]['mri']['matrix']=P
for s in ('6','8','9','65','178','179'): S_[s]['mri']['matrix']=final.inplane((s,put(P0[s],x[s])))[1].tolist()
J['about']+=' Planes from the joint fit of all sections.'; json.dump(J,open(B+'joint/transforms_joint.json','w'))
P2={}; [P2.update(json.load(open(f))) for f in sorted(glob.glob(B+'joint/place2_?.json'))]
def sec(s,st,W,like): return dict(mm_per_px=[.031,.031],mri=dict(matrix=np.asarray(W).tolist()),slab=dict(matrix=[[1,0,0],[0,1,0]],stain=st,session=like['session'],origin_um=like['origin_um']))
prev=json.load(open(B+'r250/prev/transforms_full.json'))['sections']
for s,(st,n) in KEEP_W.items(): S_[s]=sec(s,st,put(np.array(prev[s]['mri']['matrix']),x[str(n)]),prev[s]['slab'])
for s,o in SW.items():
    q=old[s]['slab']; st=q['stain']; W=np.array(S_[s]['mri']['matrix'])@np.linalg.inv(np.vstack([q['matrix'],[0,0,1]])); f=glob.glob(B+f'joint/sheets/{s}_{st}_*.npz')[0]; D=OW.prep(*OW.sheets(f)); w0,s0=refine(D,x[s],(E@W)[:2],(80,80,100)); w1,s1=refine(D,x[o],(E@W)[:2],(80,80,100)); print(s,st,'agreement on its own plane %.3f, on the plane of %s %.3f'%(s0,o,s1)); S_[s]=sec(s,st,w1,q)
json.dump(J,open(B+'joint/transforms_full.json','w')); json.dump(dict(J,sections={k:v for k,v in S_.items() if 'slab' in v}),open(B+'joint/transforms_check.json','w'))
