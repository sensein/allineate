from zreal import *
def safe(k):
    try: return one(k)
    except Exception as e: return dict(k=k,err=type(e).__name__+': '+str(e)[:100])
if __name__=='__main__':
    i,n=int(sys.argv[1]),int(sys.argv[2]); K=[]
    for s in sorted(S.slab,key=int):
        q=D[s]['slab']; st=[q['stain']]
        for f in sorted(glob.glob(B+f'sweep2/sub-MITU01_{s}_NN_{q["session"]}.npz')): st.append('NN')
        K+=[(s,a,q['session']) for a in dict.fromkeys(st)]
    if len(sys.argv)>3: K=[k for k in K if k[0] in sys.argv[3:]]
    K=K[i::n]; R=[]
    with ProcessPoolExecutor(5) as ex:
        for r in ex.map(safe,K):
            R.append(r); print(r['k'][:2],r.get('err') or f"r {r['r']:+.3f} controls sd {np.std(r['control']):.3f} quadrants {[round(x,2) for x in r['quad']]}",flush=True); json.dump(R,open(B+f'data/{os.environ.get('ZTAG','zall')}_{i}.json','w'))
