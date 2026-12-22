"""Missing, empty and cut-off parts of every shown slab, from the image files (level 5)."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *
J=json.load(open(B+'joint/transforms_full.json'))['sections']
def one(a):
    s,st=a; ses=J[s]['slab']['session']; d=np.load(glob.glob(B+f'data/evalcache2/sub-MITU01_ses-{ses}_{s}_{st}_1_L5.npz')[0]); sh=np.load(file(s,st)); bg,sg=float(sh['bg']),float(sh['signal']); ch=[int(c) for c in d['chunk']]; o={}
    for i,c in enumerate(ch):
        v=d[f'v{i}']; o[c]=dict(zero=round(float((v==0).mean()),3),p999=round(float(np.percentile(v[::2,::2,::2],99.9))-bg,1),y=float(d['tr'][i][1])/1000)
    m=sh['tissue']; w=sh['sp'][2]; edge=[float(m[:3].any(0).sum()*w),float(m[-3:].any(0).sum()*w)]
    return dict(s=s,st=st,strips=o,signal=sg,bg=bg,edge_mm=[round(x,1) for x in edge],rows=int(m.shape[0]))
if __name__=='__main__':
    S=json.load(open(B+'joint/stack/shown.json')); K=[(s,st) for st in S for s in S[st]]
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex: R=list(ex.map(one,K))
    json.dump(R,open(B+'r250/parts.json','w')); al={}
    for r in R: al.setdefault(r['s'],set()).update(map(int,r['strips']))
    for r in sorted(R,key=lambda r:(int(r['s']),r['st'])):
        c=sorted(map(int,r['strips'])); mis=sorted(set(range(1,max(al[r['s']])+1))-set(c)); emp=[k for k,v in r['strips'].items() if v['p999']<.15*r['signal'] or v['zero']>.9]; cut=[x for x in r['edge_mm']]
        if mis or emp or max(cut)>8: print(r['s'],r['st'],'missing',mis,'empty',emp,'tissue at the outer edges (mm)',cut,'strips',len(c),'of',max(al[r['s']]))
