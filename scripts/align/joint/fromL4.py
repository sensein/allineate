"""Strips whose level 5 is missing in the archive but whose level 4 is there: level 5 made from level 4 (mean over 2 x 2 x 2), added to the corrected cache at their stored places."""
import sys; sys.path[:0]=[__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/rev244']; from common import *; import zarr
MAN={}
for l in list(open(B+'data/zarr/manifest.tsv'))[1:]: z,a,p=l.rstrip('\n').split('\t'); MAN[p]=(z,a)
L=[('16','LEC','20220318h15m33s47',7),('24','YO','20220310h18m01s48',4),('25','LEC','20220315h17m32s36',1),('26','NN','20220317h17m41s16',9),('53','LEC','20211226h18m00s52',5),('65','YO','20211222h12m30s05',2),('65','YO','20211222h12m30s05',9)]
if __name__=='__main__':
    out=[]
    for s,st,ses,c in L:
        p=next((k for k in MAN if f'_ses-{ses}_sample-{s}_stain-{st}_run-1_chunk-{c}_SPIM.ome.zarr' in k),None)
        if p is None: print(s,st,c,'not in the local copy'); continue
        z,a=MAN[p]; g=zarr.open_group(B+'data/zarr/'+z,mode='r'); at=dict(g.attrs); ds=(at.get('ome') or at)['multiscales'][0]['datasets']; t=lambda i:{q['type']:q[q['type']][-3:] for q in ds[i]['coordinateTransformations']}
        try: v=np.asarray(g['4'][...]); v=v.reshape(v.shape[-3:]).astype(np.float32)
        except Exception as e: print(s,st,c,'level 4 not readable',str(e)[:60]); continue
        q=[n//2*2 for n in v.shape]; w=v[:q[0],:q[1],:q[2]].reshape(q[0]//2,2,q[1]//2,2,q[2]//2,2).mean((1,3,5)); tr=np.array(t(0)['translation'],float); sc=np.array(t(0)['scale'],float)*32
        f=B+f'data/evalcache3/sub-MITU01_ses-{ses}_{s}_{st}_1_L5.npz'; d=np.load(f); ch=[str(x) for x in d['chunk']]; print(s,st,c,'shape',w.shape,'of',d['v0'].shape,'max %.0f p99 %.0f zero %.2f'%(w.max(),np.percentile(w,99),(w==0).mean()),'y %.0f'%tr[1],'others',dict(zip(ch,np.round(d['tr'][:,1]).tolist())))
        if str(c) in ch or w.max()==0: continue
        V=[d[f'v{i}'] for i in range(len(ch))]+[np.round(w).astype(d['v0'].dtype)]; T=np.r_[d['tr'],[tr]]; S=np.r_[d['scale'],[sc]]; A=list(map(str,d['asset']))+[a]; C=ch+[str(c)]; o=np.argsort(T[:,1],kind='stable'); os.remove(f); np.savez(f,chunk=[C[i] for i in o],scale=S[o],tr=T[o],asset=[A[i] for i in o],**{f'v{k}':V[i] for k,i in enumerate(o)}); out.append((s,st,ses,c,tr.tolist(),(sc/32).tolist(),a))
    json.dump(out,open(B+'v3/fromL4.json','w'))
