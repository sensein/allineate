import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/v3']; from unitfault import *
def one(a):
    f,c,p=a; d=np.load(f); ch=[str(x) for x in d['chunk']]; y=d['tr'][:,1]/1000; sc=np.median(d['scale'],0); n=int(round((d['v0'].shape[1]*sc[1]-p)/sc[1])); H=[hp(d[f'v{i}']) for i in range(len(ch))]; M=np.array([[join(H[i],H[j],n,sx=sc[2]/1000)[0] if i!=j else 0 for j in range(len(ch))] for i in range(len(ch))]); return os.path.basename(f),ch,y,M
if __name__=='__main__':
    L=[('127','NN',6650),('67','NN',6370),('67','YO',6370),('15','LEC',6402),('15','YO',6402),('11','LEC',6374)]; K=[]
    for s,st,p in L: K+=[(f,0,p) for f in glob.glob(B+f'data/evalcache2/sub-MITU01_ses-*_{s}_{st}_1_L5.npz')]
    K+=[(f,0,5500) for f in glob.glob(B+'data/evalcache2/sub-MITU01h3_ses-20211215h17m13s54_15_*_L5.npz')]
    with ProcessPoolExecutor(12) as ex:
        for n,ch,y,M in ex.map(one,K):
            print(n,'y',dict(zip(ch,y.round(1)))); 
            for i,c in enumerate(ch): j=np.argsort(-M[i])[:2]; k=np.argsort(-M[:,i])[:2]; print('   ',c,'followed by',[(ch[q],round(M[i,q],2)) for q in j],'preceded by',[(ch[q],round(M[q,i],2)) for q in k])
