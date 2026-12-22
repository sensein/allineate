"""Neuroglancer stack of slabs in the scanner frame of the MRI (issue #239): one 3D affine per strip, and a merged overview clipped between each slab's faces."""
import sys; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B+'wt-follow/src',B+'wt-follow/scripts',B]
from zflow import *; import illumination_eval as EV,hwseg.illumination as IL
SPACING=.953; FACES_FROM={('10','LEC'):'NN',('20','LEC'):'NN',('53','LEC'):'NN'}; MRI='https://dandiarchive.s3.amazonaws.com/zarr/cbaf26b7-01c0-49dc-9674-7bfe9a4b0759/|zarr3:'; ZIDS={l.split('\t')[1]:l.split('\t')[0] for l in list(open(B+'data/zarr/manifest.tsv'))[1:]}
LIKE_YO={('64','NN'),('69','NN')}                                      # strips dealt out in reverse (64) or mixed order (69) across the slab; they belong where the files of YO put the same numbers
_load=EV.load
def _load_repaired(cache,sub,sample,stain,**k):
    L=_load(cache,sub,sample,stain,**k)
    if sub=='sub-MITU01' and (sample,stain) in LIKE_YO:
        y={str(q['chunk']):q['tr'] for q in _load(cache,sub,sample,'YO',**k)}
        for q in L: q['tr']=np.array(y[str(q['chunk'])],float); q['note']='positions of YO'
        L=sorted(L,key=lambda q:q['tr'][1])
    return L
EV.load=_load_repaired
STAIN_FIX=json.load(open(B+'rev244/stain_affine.json'))
def slab(s,st,ses,Q,P):
    """everything needed for one slab. Q: photo mm -> slab mm (2 x 3), P: photo mm -> scanner mm (3 x 3)"""
    L=EV.load(B+'data/evalcache2','sub-MITU01',s,st,session=ses); f=IL.estimate(EV.strips_of(L),L[0]['scale'])
    if (s,st) in FACES_FROM:                                             # haze misled the faces; stains of one session show the same slab in the same place
        N_=EV.load(B+'data/evalcache2','sub-MITU01',s,FACES_FROM[s,st],session=ses); h=IL.estimate(EV.strips_of(N_),N_[0]['scale']); dz,dy,dx=np.array(f.origin_um)-np.array(h.origin_um); H,W=f.top_um.shape; y,x=(np.arange(H)+.5)*L[0]['scale'][1]+dy,(np.arange(W)+.5)*L[0]['scale'][2]+dx; t,e=h.surfaces(y,x); f.top_um,f.bottom_um=t-dz,e-dz; hs=N_[0]['scale']; f.tissue=ndi.map_coordinates(h.tissue.astype(float),np.meshgrid(y/hs[1]-.5,x/hs[2]-.5,indexing='ij'),order=0)>.5; f.record['thickness_um']=h.record['thickness_um']
    # Q is in the frame of the stain it was fitted on. Where another stain shows the tissue elsewhere (other strip spacing), its own correction comes first
    c_=STAIN_FIX.get(s,{}).get(st)
    if c_: Q=np.asarray(Q,float); Q=np.c_[np.array(c_['A'])@Q[:,:2],np.array(c_['A'])@Q[:,2]+c_['t']]
    # another stain can start at another strip
    o_=(np.array(f.origin_um)-np.array(S.record['sections'][s]['slab']['origin_um']))/1000; Q=np.array(Q,float).copy(); Q[:,2]-=o_[[2,1]]
    sp=np.array(L[0]['scale']); o=np.array(f.origin_um); yy,xx=np.nonzero(f.tissue); G=np.c_[(xx+.5)*sp[2]/1000,(yy+.5)*sp[1]/1000,np.ones(len(xx))]; mid=(f.top_um+f.bottom_um)[f.tissue]/2000
    c=np.linalg.lstsq(G,mid,rcond=None)[0]; r=mid-G@c; k=np.abs(r)<3*np.median(np.abs(r))+.05; c=np.linalg.lstsq(G[k],mid[k],rcond=None)[0]; T=f.record['thickness_um']/1000; n=np.cross(P[:,0],P[:,1]); n/=np.linalg.norm(n); q=SPACING/T
    # slab mm (x, y, z from the slab's origin) -> scanner mm; +z runs to the front, against n
    Qi=np.linalg.inv(np.vstack([Q,[0,0,1]])); A=np.zeros((3,4)); A[:,:2]=P[:,:2]@Qi[:2,:2]; A[:,3]=P[:,:2]@Qi[:2,2]+P[:,2]; A+=np.outer(n,[q*c[0],q*c[1],-q,q*c[2]])
    M=A.copy(); M[:,3]=(A[:,3]-A[:,:3]@(o[[2,1,0]]/1000))*1000                                                    # file um (x, y, z) -> scanner um
    return dict(sample=s,stain=st,session=ses,fld=f,L=L,A=A,M=M,n=n,T=T,Q=Q,P=P,mid=c,bow=np.percentile(r,[2,98]),b=f.background,signal=f.record['signal'])
def as_filed(d):
    """{asset: (translation, voxel size)} at level 0, (z, y, x) in um, as the files state them, before any repair"""
    f=np.load(B+f"data/evalcache2/sub-MITU01_ses-{d['session']}_{d['sample']}_{d['stain']}_1_L5.npz"); return {str(a):(np.array(t,float),np.array(c,float)/32) for a,t,c in zip(f['asset'],f['tr'],f['scale'])}
def layer(d,thr=.3):
    filed=as_filed(d)
    dims={'t':[1,'s'],"c'":[1,''],'z':[1e-6,'m'],'y':[1e-6,'m'],'x':[1e-6,'m']}; src=[]; m=d['M']
    for q in d['L']:
        R=np.zeros((5,6)); R[0,0]=R[1,1]=1
        for i,row in enumerate((2,1,0)): R[2+i,2:5]=m[row,[2,1,0]]; R[2+i,5]=m[row,3]                              # z = S, y = A, x = R from (z, y, x)
        t0_,v0=filed[q['asset']]; K=np.asarray(q['scale'])/32/v0; R[2:,5]+=R[2:,2:5]@(np.asarray(q['tr'])-K*t0_); R[2:,2:5]*=K     # true = (file - file origin) * K + true origin
        src.append(dict(url=f"zarr://https://dandiarchive.s3.amazonaws.com/zarr/{ZIDS[q['asset']]}/",transform=dict(outputDimensions=dims,matrix=np.round(R,8).tolist())))
    sh=f"// slab {d['sample']}, {d['stain']}: background {d['b']:.0f}, tissue {d['signal']:.0f} counts above it; darker voxels are left out\n#uicontrol float cut slider(min=0, max=1, default={thr})\n#uicontrol float gain slider(min=0.2, max=4, default=0.6)\nvoid main() {{\n  float v = (float(toRaw(getDataValue())) - {d['b']:.1f}) / {d['signal']:.1f};\n  if (v < cut) {{ emitTransparent(); return; }}\n  emitGrayscale(clamp(v * gain, 0.0, 1.0));\n}}\n".replace('emitGrayscale(clamp(v * gain, 0.0, 1.0))','emitGrayscale(v * gain)')
    return dict(type='image',name=f"slab {d['sample']} {d['stain']}",source=src,shader=sh,opacity=1,blend='default',tab='rendering')
def state(layers,pos=(5000,25000,-12000),scale=230,layout='4panel',mri=True):
    ls=[dict(type='image',name='MRI (EPIC flip-2)',source=MRI,shader='#uicontrol invlerp normalized(range=[14,48])\nvoid main() { emitGrayscale(normalized()); }',opacity=1)] if mri else []
    return dict(dimensions={'x':[1e-6,'m'],'y':[1e-6,'m'],'z':[1e-6,'m'],'t':[1,'s']},position=[*pos,0],crossSectionScale=scale,projectionScale=220000,layout=layout,showAxisLines=True,showDefaultAnnotations=False,layers=ls+layers)
def merge(ds,out,step=.12):
    """uint16 volume on the grid of the MRI: 1000 = typical tissue of the slab, 0 = nothing there"""
    import zarr,zarr.codecs; shape=(1400,1600,640); t0=np.array([-94737.1435058594,-72597.5341796875,-33126.3924609375])/1000; V=np.zeros(shape,np.uint16)
    for d in ds:
        f,L=d['fld'],d['L']; sp=np.array(L[0]['scale']); mos=IL.stitch(EV.with_model(f,L),[q['tr'] for q in L],sp); H,W=f.tissue.shape; cor=np.array([[x,y,z,1] for x in (0,W*sp[2]/1000) for y in (0,H*sp[1]/1000) for z in (d['mid'][2]-2,d['mid'][2]+3)])@d['A'].T; lo=np.maximum(np.floor((cor.min(0)[::-1]-t0)/step).astype(int),0); hi=np.minimum(np.ceil((cor.max(0)[::-1]-t0)/step).astype(int)+1,shape); Pi=np.linalg.pinv(d['P'][:,:2]); Q=d['Q']; cnt=0
        for z in range(lo[0],hi[0]):
            y,x=np.mgrid[lo[1]:hi[1],lo[2]:hi[2]]; ras=np.stack([t0[2]+x*step,t0[1]+y*step,np.full(x.shape,t0[0]+z*step)],-1); e=ras-d['P'][:,2]; off=e@d['n']; k=np.abs(off)<=SPACING/2
            if not k.any(): continue
            ph=e[k]@Pi.T; u=ph@Q[:,:2].T+Q[:,2]; iy,ix=u[:,1]*1000/sp[1]-.5,u[:,0]*1000/sp[2]-.5; ok=(iy>0)&(iy<H-1)&(ix>0)&(ix<W-1); r=.5-off[k]/SPACING                    # relative depth: front (n negative) = high z
            top=ndi.map_coordinates(f.top_um,[iy,ix],order=1); bot=ndi.map_coordinates(f.bottom_um,[iy,ix],order=1); zz=(top+np.clip(r,.04,.96)*(bot-top))/sp[0]-.5; v=ndi.map_coordinates(mos,[zz,iy,ix],order=1); g=np.where(ok&(v>0),np.clip((v-d['b'])/d['signal'],0,60)*1000,0); g=np.where(g>120,g,0); a=V[z,lo[1]:hi[1],lo[2]:hi[2]]; b=np.zeros(k.shape); b[k]=g; new=b>a; a[new]=b[new].astype(np.uint16); cnt+=int((b>0).sum())
        print('merged',d['sample'],d['stain'],'%.0f mm3'%(cnt*step**3),flush=True)
    import shutil; shutil.rmtree(out,ignore_errors=True); g=zarr.open_group(out,mode='w',zarr_format=3); ds_=[]; w=V
    for lv in range(5):
        up=tuple(-(-n//64)*64 for n in w.shape); a=g.create_array(str(lv),shape=(1,1,*w.shape),chunks=(1,1,64,64,64),shards=(1,1,*up),dtype='uint16',fill_value=0,compressors=zarr.codecs.BloscCodec(cname='zstd',clevel=5,shuffle='shuffle',typesize=2),dimension_names=['t','c','z','y','x']); a[0,0]=w; fz=2**lv; um=step*1000
        ds_.append(dict(path=str(lv),coordinateTransformations=[dict(type='sequence',input=dict(path=str(lv)),output=dict(name='physical'),transformations=[dict(type='scale',scale=[1.,1.]+[um*fz]*3),dict(type='translation',translation=[0.,0.]+[float(q*1000+um*(fz-1)/2) for q in t0])])]))
        if lv<4:
            p=[(0,n%2) for n in w.shape]; q=np.pad(w,p); s=[n//2 for n in q.shape]; r=q.reshape(s[0],2,s[1],2,s[2],2); c=(r>0).sum((1,3,5),dtype=np.uint8); w=np.where(c>=3,r.sum((1,3,5),dtype=np.uint32)/np.maximum(c,1),0).astype(np.uint16)
    g.attrs['ome']=dict(version='0.6',multiscales=[dict(name='slabs',type='mean',coordinateSystems=[dict(name='physical',axes=[dict(name='t',type='time',unit='second'),dict(name='c',type='channel'),*[dict(name=x,type='space',unit='micrometer') for x in 'zyx']])],datasets=ds_)])
if __name__=='__main__':
    D=S.record['sections']; ds=[]
    for s in ('37','60','73','99','128'):
        q=D[s]; ds.append(slab(s,q['slab']['stain'],q['slab']['session'],np.array(q['slab']['matrix']),np.array(q['mri']['matrix']))); d=ds[-1]; print(s,len(d['L']),'strips, thickness %.2f mm, z scale %.3f, bow 2 to 98 %%: %.2f to %.2f mm, volume factor %.3f, handedness %+d'%(d['T'],SPACING/d['T'],*d['bow'],abs(np.linalg.det(d['A'][:,:3])),np.sign(np.linalg.det(d['A'][:,:3]))),flush=True)
        # the surface halfway between the faces must land where transforms.json says
        u=np.array([[40.,30.],[70.,45.]]); z=u@d['mid'][:2]+d['mid'][2]; a=np.c_[u,z,np.ones(2)]@d['A'].T; ph=(u-d['Q'][:,2])@np.linalg.inv(d['Q'][:,:2]).T; print('   check against photo and MRI matrices: %.1e mm'%np.abs(a-(ph@d['P'][:,:2].T+d['P'][:,2])).max())
    json.dump(state([layer(d) for d in ds]),open(B+'stack/five_strips.json','w')); merge(ds,B+'stack/five_merged.ome.zarr')
    json.dump([dict(sample=d['sample'],stain=d['stain'],M=d['M'].tolist(),thickness=d['T'],background=d['b'],signal=d['signal'],strips=len(d['L'])) for d in ds],open(B+'stack/five.json','w'))
