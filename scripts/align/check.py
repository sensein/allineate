from landmarks import *; import json
A={int(k):v for k,v in json.load(open(B+'data/affine.json')).items()}; T=table(C0)
show(errors(lambda s,xy:C0[s]['P']@np.r_[xy,1],T),'coarse'); r=errors(lambda s,xy:np.array(A[s]['P'])@np.r_[xy,1],T); show(r,'affine')
for x in sorted(r,key=lambda x:-x[2])[:8]: print('    worst',x[0],x[1],'%.2f mm, in plane %.2f, through %.2f'%x[2:])
S=np.array(sorted(A)); N=np.array([A[s]['normal'] for s in S]); m=np.median(N,0); m/=np.linalg.norm(m); ang=np.degrees(np.arccos(np.clip(N@m,-1,1))); print('median normal (RAS)',m.round(3),'angle from it: median %.1f 90th %.1f max %.1f deg'%(np.median(ang),np.percentile(ang,90),ang.max()),'over 5 deg:',[(int(s),round(float(a),1)) for s,a in zip(S,ang) if a>5])
# position along the normal at one fixed axis point (centre of the brain in the plane)
P=[np.array(A[s]['P']) for s in S]; cen=np.array([p@np.array([55,36,1.]) for p in P]); q0=np.median(cen,0); pos=[]
for p,n in zip(P,N): pos.append(((p[:,2]-q0)@n)/(m@n))
pos=np.array(pos); 
import itertools
sl=np.median([(pos[j]-pos[i])/(S[j]-S[i]) for i,j in itertools.combinations(range(len(S)),2)]); b=np.median(pos-sl*S); e=pos-(b+sl*S); print('position = %.2f %+.4f mm x sample'%(b,sl),'residual: median abs %.2f, 90th %.2f, max %.2f mm'%(np.median(abs(e)),np.percentile(abs(e),90),abs(e).max()),'over 2 mm:',[(int(s),round(float(x),1)) for s,x in zip(S,e) if abs(x)>2])
d=np.diff(pos)*np.sign(sl); g=np.diff(S); print('steps against the order:',[(int(S[i]),int(S[i+1]),round(float(d[i]),2)) for i in range(len(d)) if d[i]<=0]); 
for k in (1,2,3): v=d[g==k]; print(f'  {k} apart in number: n {len(v)} step {np.median(v):.2f} mm (sd {v.std():.2f})')
v=[(int(S[i]),int(S[i+1]),int(g[i]),round(float(d[i]),1)) for i in range(len(d)) if g[i]>3]; print('  larger gaps (from, to, numbers, mm):',v)
sc=np.array([A[s]['scales'] for s in S]); print('scale (MRI mm per 2 mm-grid mm): median %.3f %.3f'%tuple(np.median(sc,0)),'range',sc.min(0).round(3),sc.max(0).round(3)); print('score gain worst',min((v['score'],k) for k,v in A.items()))
np.savez(B+'data/stack.npz',S=S,pos=pos,res=e,slope=sl,icpt=b,ang=ang)
