"""For each shown slab and stain: strips that are missing, empty although another stain has tissue there, and tissue cut off at the outer strip."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *
R=json.load(open(B+'r250/parts.json')); BY={}
for r in R: BY.setdefault(r['s'],{})[r['st']]=r
def tissue_in(s,st,y0,h=5.8):                 # mm2 of tissue between y0 and y0+h of a stain's frame (stored positions)
    d=np.load(file(s,st)); sp=d['sp']; o=min(v['y'] for v in BY[s][st]['strips'].values()); a=int((y0-o+.8)/sp[1]); b=int((y0-o+h-.2)/sp[1]); return float(d['tissue'][max(a,0):max(b,0)].sum()*sp[1]*sp[2])
REP={('11','6'),('28','10'),('34','10'),('72','11'),('90','11'),('94','11'),('109','11'),('76','10'),('76','11'),('76','12')}       # repeats of other strips, not used
out={}
for s,q in BY.items():
    al=set(int(c) for r in q.values() for c in r['strips'])
    for st,r in q.items():
        have=set(map(int,r['strips'])); mis=sorted(set(range(1,max(al)+1))-have); emp=[]
        for c,v in r['strips'].items():
            if (s,c) in REP: continue
            if v['p999']<.15*r['signal'] or v['zero']>.9:
                t=max([tissue_in(s,k,q[k]['strips'][c]['y']) for k in q if k!=st and k!='LEC' and c in q[k]['strips']] or [0]); 
                if t>30: emp.append(int(c))
        cut=[x for x in r['edge_mm']] if st!='LEC' else [0,0]; o={}
        if mis: o['missing_strips']=mis
        if emp: o['empty_strips']=sorted(emp)
        if max(cut)>=15: o['cut_off_mm']=[round(x) for x in cut]
        if o: out.setdefault(s,{})[st]=o
json.dump(out,open(B+'r250/parts2.json','w')); [print(s,out[s]) for s in sorted(out,key=int)]
