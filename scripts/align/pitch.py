from common import *; import stainfix as SF
def frames(s):
    o={}
    for st in ('NN','YO','LEC'):
        f=glob.glob(B+f"data/evalcache2/sub-MITU01_ses-{REC[s]['slab']['session']}_{s}_{st}_1_L5.npz")
        if f: d=np.load(f[0]); o[st]={str(c):(round(float(t[1])/1000,2),round(float(t[2])/1000,2)) for c,t in zip(d['chunk'],d['tr'])}
    return o
def yn(s):                                    # YO frame from NN frame, whatever stain was fitted
    r=REC[s]['slab']['stain']; REC[s]['slab']['stain']='NN'; x=SF.one((s,'YO')); REC[s]['slab']['stain']=r; x['fitted']=r; return x
if __name__=='__main__':
    G=['13','15','16','17','19','20','21','22','23','24','25','26','34','36','53','56','57','72','76','110']
    for s in G: f=frames(s); print(s,'fitted',REC[s]['slab']['stain'],{k:(sorted(v.values())[:3],'...',sorted(v.values())[-1]) for k,v in f.items()},'NN=LEC' if f.get('NN')==f.get('LEC') else 'max diff %s'%max([abs(f['NN'][c][0]-f['LEC'][c][0]) for c in f.get('NN',{}) if c in f.get('LEC',{})] or [None],key=lambda x:x or 0))
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',4))) as ex: R=[r for r in ex.map(yn,[g for g in G if g!='53'])]
    json.dump(R,open(B+'rev244/yn.json','w'))
    for r in R: print(r['s'],r.get('err') or 'NN -> YO scale y %.3f x %.3f moves %.2f max %.2f before %.2f after %.2f over1 %.2f cover %.2f T %s'%(r['scale_y'],r['A'][0][0],r['moves'],r['moves_max'],r['before'],r['after'],r['over1'],r['cover'],np.round(r['T'],2)))
