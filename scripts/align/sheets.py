"""Flat sheets of each slab at 9 relative depths (0.1 = back .. 0.9 = front), one file per slab and stain, in the frame of the slab's fitted stain."""
import sys; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B]; from build_stack import *; from concurrent.futures import ProcessPoolExecutor
D=S.record['sections']; F=np.arange(.1,.91,.1); OUT=B+'joint/sheets/'; os.makedirs(OUT,exist_ok=True)
def one(a):
    sub,s,st,ses=a; tag=f"{s if sub=='sub-MITU01' else 'h3-'+s}_{st}_{ses}"
    if os.path.exists(OUT+tag+'.npz'): return tag,'have'
    try:
        if s in D and sub=='sub-MITU01': q=D[s]; d=slab(s,st,ses,np.array(q['slab']['matrix']),np.array(q['mri']['matrix'])); f,L=d['fld'],d['L']; ref=np.array(q['slab']['origin_um'])
        else: L=EV.load(B+'data/evalcache2',sub,s,st,session=ses); f=IL.estimate(EV.strips_of(L),L[0]['scale']); ref=np.array(f.origin_um)
        sp=np.array(L[0]['scale']); mos=IL.stitch(EV.with_model(f,L),[x['tr'] for x in L],sp); sh=np.array([IL.sheet(mos,f,sp,float(x)) for x in F]).astype(np.float32)
        np.savez_compressed(OUT+tag+'.npz',sh=sh,f=F,sp=sp/1000,off=(np.array(f.origin_um)-ref)/1000,tissue=f.tissue,bg=f.background,signal=f.record['signal'],T=f.record['thickness_um']/1000,sub=sub); return tag,'ok %.2f'%(f.record['thickness_um']/1000)
    except (SystemExit,ValueError) as e: return tag,str(e)[:120]
if __name__=='__main__':
    K=set()
    for f in glob.glob(B+'data/evalcache2/sub-MITU01*_L5.npz'):
        m=re.match(r'(sub-MITU01(?:h3)?)_ses-([^_]+)_([^_]+)_([^_]+)_1_L5',os.path.basename(f)); s=m[3]
        if s in ('155','156','157'): continue
        if m[4] not in('NN','YO','LEC'): continue
        if m[1]=='sub-MITU01h3' or s not in D or m[2]==D[s]['slab']['session']: K.add((m[1],s,m[4],m[2]))
    print(len(K))
    with ProcessPoolExecutor(int(os.environ.get('SLURM_CPUS_PER_TASK',8))) as ex:
        for t,r in ex.map(one,sorted(K)): 
            if r!='have': print(t,r,flush=True)
