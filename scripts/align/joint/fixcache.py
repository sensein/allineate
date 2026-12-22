"""Copies of the cached strips with corrected positions: data/evalcache3 (level 5) and data/evalcache_l4c. Everything else is linked. Stored values stay in evalcache2."""
import sys,shutil; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *
R=json.load(open(B+'v3/unitfault.json')); FIX={}; LOG=[]
for o in R:
    if not o['sub'].startswith('sub-MITU01') or not o['faults'] or (o['s'],o['st'],o['sub']) in (('69','NN','sub-MITU01'),): continue
    f=f"{o['sub']}_ses-{o['ses']}_{o['s']}_{o['st']}_{o['run']}"; FIX[f]={e['chunk']:e['regular'] for e in o['faults']}; LOG.append((f,FIX[f]))
DARK=json.load(open(B+'v3/dark.json')); OUT={'sub-MITU01_ses-20220322h10m15s10_15_YO_1':['5'],**{f'sub-MITU01_ses-20211123h17m20s20_76_{t}_1':['10','11','12'] for t in ('NN','YO','LEC')}}       # 76: at their regular places these strips lie outside the brain in the MRI
XFIX={f'sub-MITU01_ses-20211007h18m22s29_28_{t}_1':('10','9',2550.) for t in ('NN','YO','LEC')}         # strip, neighbor, x from the neighbor (um): measured where they overlap
#      # strips without tissue add nothing; strip 5 of 15 YO lacks 13 mm in its middle and does not fit
def write(src,dst,f,lv,fn):
    d=np.load(src); k=dict(d); k['tr']=fn(k['chunk'],np.array(d['tr'],float)); np.savez(dst,**k)          # same order as stored files; load() sorts by y itself below
    if f in XFIX:
        c,nb,dx=XFIX[f]; h=[str(q) for q in k['chunk']]; k['tr'][h.index(c),2]=k['tr'][h.index(nb),2]+dx; np.savez(dst,**k)
    # load() expects the strips sorted along y
    d=np.load(dst); drop=set(DARK.get(f,[]))|set(OUT.get(f,[])); o=np.array([i for i in np.argsort(d['tr'][:,1],kind='stable') if str(d['chunk'][i]) not in drop]); n={q:d[q][o] for q in ('chunk','scale','tr','asset')}; n.update({f'v{i}':d[f'v{j}'] for i,j in enumerate(o)}); np.savez(dst,**n)
def trend(fx):
    def g(ch,tr):
        c=np.array([int(re.sub(r'\D','',str(x))) for x in ch]); t=tr.copy(); good=np.array([q not in fx for q in c])
        for i,q in enumerate(c):
            if q in fx:
                t[i,1]=fx[q]
                for a in (0,2):                      # z and x continue the drift of the good strips
                    w=np.argsort(np.abs(c[good]-q))[:4]; p=np.polyfit(c[good][w],tr[good][w,a],1); t[i,a]=np.polyval(p,q)
        return t
    return g
def like(other):
    def g(ch,tr):
        y=dict(zip(map(str,other['chunk']),np.array(other['tr'],float))); return np.array([y[str(c)] for c in ch])
    return g
if __name__=='__main__':
    for src,dst in (('data/evalcache2/','data/evalcache3/'),('data/evalcache_l4/','data/evalcache_l4c/')):
        shutil.rmtree(B+dst,ignore_errors=True); os.makedirs(B+dst); n=0
        for p in sorted(os.listdir(B+src)):
            b=re.sub(r'_L\d\.npz$','',p); a,c=B+src+p,B+dst+p
            if b in FIX: write(a,c,b,5,trend(FIX[b])); n+=1
            elif re.search(r'(20220113h16m46s11_64_NN|20211214h18m26s20_69_NN)_',p): write(a,c,b,5,like(np.load(a.replace('_NN_','_YO_')))); n+=1
            elif re.search(r'20211214h20m22s55_67_(NN|YO)_',p): write(a,c,b,5,lambda ch,tr:np.c_[np.full(len(tr),np.median(tr[:,0])),tr[:,1].max()-tr[:,1],np.full(len(tr),np.median(tr[:,2]))]); n+=1             # order of the strips reversed in both stains
            elif b in OUT: write(a,c,b,5,lambda ch,tr:tr); n+=1
            else: os.symlink(a,c)
        print(dst,n,'files with corrected positions')
    for f,x in LOG: print(f,x)
    json.dump(FIX,open(B+'v3/fixed_positions.json','w'),indent=1)
