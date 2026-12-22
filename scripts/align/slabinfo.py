from build_stack import *; from concurrent.futures import ProcessPoolExecutor
D=S.record['sections']
def one(a):
    s,st,ses=a; q=D[s]
    try: d=slab(s,st,ses,np.array(q['slab']['matrix']),np.array(q['mri']['matrix'])); return dict(sample=s,stain=st,session=ses,layer=layer(d),M=d['M'].tolist(),thickness=d['T'],bow=[float(x) for x in d['bow']],background=d['b'],signal=d['signal'],note=d['L'][0]['note'],strips=len(d['L']),warnings=d['fld'].record['warnings'])
    except (SystemExit,ValueError) as e: return dict(sample=s,stain=st,session=ses,err=str(e)[:150])
if __name__=='__main__':
    K=[]
    for s in sorted(S.slab,key=int):
        for f in sorted(glob.glob(B+f'sweep2/sub-MITU01_{s}_*_{D[s]["slab"]["session"]}.npz'))+sorted(glob.glob(B+f'data/center_extra/sub-MITU01_{s}_*_{D[s]["slab"]["session"]}.npz')): K.append((s,re.search(r'MITU01_[^_]+_([A-Za-z]+)_',f)[1],D[s]['slab']['session']))
    with ProcessPoolExecutor(16) as ex: R=list(ex.map(one,sorted(set(K),key=lambda k:(int(k[0]),k[1]))))
    json.dump(R,open(B+'stack/slabs.json','w')); import collections; print(len(R),collections.Counter((r['stain'],'err' in r) for r in R)); print([(r['sample'],r['stain'],r['err']) for r in R if 'err' in r]); print('strips per stain',{t:sum(r['strips'] for r in R if r['stain']==t and 'err' not in r) for t in ('NN','YO','LEC')})
