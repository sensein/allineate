import sys,os; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B]; from build_all import *
KEEP=json.load(open(B+'stack/verdict.json'))['passed']+['57','81','58','104','178','50','64','65','67','68']
if __name__=='__main__':
    for st in (os.environ.get('STAINS') or 'YO NN LEC').split():
        S_=[(s,st) for s in KEEP if glob.glob(B+f"data/evalcache2/sub-MITU01_ses-{D[s]['slab'].get('sessions',{}).get(st,D[s]['slab']['session'])}_{s}_{st}_1_L5.npz") and (s,st) not in BROKEN and (s,st) not in (('64','LEC'),('104','LEC'),('65','NN'),('85','NN'),('127','NN'))]; V=np.zeros(SH,np.uint16).ravel(); n=[]
        with ProcessPoolExecutor(12) as ex:
            fs=[(s,ex.submit(piece,(s,st))) for s,_ in S_]
            for s,f in fs:
                try: _,i,v=f.result()
                except (SystemExit,ValueError) as e: print(s,st,'left out:',str(e)[:80]); continue
                k=v>V[i]; V[i[k]]=v[k]; n.append(s)
        V=V.reshape(SH); write(V,B+f'joint/stack/mitu01_{st}.ome.zarr',f'MITU01 slabs, {st}, joint fit'); print(st,len(n),'slabs, filled %.1f cm3'%((V>0).sum()*step**3/1000),flush=True)
