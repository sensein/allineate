"""Matrices, faces and strips of every slab at its place in the joint fit"""
import sys,os; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B]; from slabinfo import *
if __name__=='__main__':
    K=set()
    for s in D:
        if s in ('155','156','157') or 'slab' not in D[s]: continue
        ses=D[s]['slab']['session']
        for f in glob.glob(B+f'data/evalcache2/sub-MITU01_ses-{ses}_{s}_*_1_L5.npz'):
            st=os.path.basename(f).split('_')[3]
            if st in ('NN','YO','LEC','NPY'): K.add((s,st,ses))
        for st,o in D[s]['slab'].get('sessions',{}).items(): K.add((s,st,o))
    with ProcessPoolExecutor(14) as ex: R=list(ex.map(one,sorted(K,key=lambda k:(int(k[0]),k[1]))))
    json.dump(R,open(B+'joint/stack/slabs.json','w')); print(len(R),'ok',sum('err' not in r for r in R)); print([(r['sample'],r['stain'],r['err'][:60]) for r in R if 'err' in r])
