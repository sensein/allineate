from final import *
R=json.load(open(B+'joint/result.json')); P2={s:np.array(p) for s,p in R['P'].items()}; TH={}
for r in json.load(open(B+'stack/slabs.json')):
    if 'err' not in r and r['stain']!='LEC': TH.setdefault(r['sample'],[]).append(r['thickness'])
Tm={s:SP*float(np.median(TH[s]))/1.0 if s in TH else SP for s in IN}
for t,P in (('before',P0),('after',P2)): r=stack(P,IN,Tm); print(t,'own thickness: overlap %.1f %% of volume, pairs over %d, max %.2f, worst'%(r['overlap_pct'],r['pairs_over'],r['max_mm']),r['worst'][:4])
sp=R['spacing']; v=np.array([sp[s] for s in sorted(IN,key=num)]); print('local spacing: median %.3f, range %.3f to %.3f'%(np.median(v),v.min(),v.max()),{s:round(sp[s],3) for s in sorted(IN,key=num)[::12]})
c=json.load(open(B+'joint/planes_all.json')); t=lambda s:[round(c[s][1]*57.3/30,2),round(c[s][2]*57.3/30,2)]; print('tilt along the brain (deg, left-right and top-bottom against the common plane):',{s:t(s) for s in ('10','30','50','60','72','90','100','113','128','147','160','172')})
b=np.array([[np.degrees(np.arctan(plane(P0[s],s=s)[0][1:]))] for s in IN])[:,0]; a=np.array([[np.degrees(np.arctan(plane(P2[s],s=s)[0][1:]))] for s in IN])[:,0]; print('spread of tilt SD before',b.std(0).round(2),'after',a.std(0).round(2))
new={'57':51,'81':74}; own_={'104':'passes both checks at the joint plane','178':'passes both checks at the joint plane','57':'found at number 51','81':'found at number 74','58':'no photo; found in all three stains','50':'weak','64':'no photo; weak','65':'weak','68':'weak'}
W=[]
for s in sorted(set(IN)|set(own_)|{'6','8','9','108','179','67','88'},key=int):
    n=new.get(s,idx(s)); k=str(n) if s not in c else s; k=str(n) if s in new else s; W.append([s,n,'its own data' if s in IN or (s in own_ and 'weak' not in own_[s]) else 'its own data, weak' if s in own_ else 'neighbors, and its photo in the plane' if s not in('67','88') else 'neighbors (plane only)',own_.get(s,''),*np.round(c[k],3).tolist()])
open(B+'joint/placements.tsv','w').write('sample\tplace_as_number\tplaced_by\tnote\theight_mm\ttilt_a_mm_per_30mm\ttilt_b_mm_per_30mm\n'+'\n'.join('\t'.join(map(str,w)) for w in W)+'\n'); import collections; print(collections.Counter(w[2] for w in W)); [print(w) for w in W if w[0] not in IN]
