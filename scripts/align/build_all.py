"""All slabs that pass: merged overview per stain, and one state per stain (MRI, overview, every slab's strips as an archived layer)."""
from build_stack import *; from concurrent.futures import ProcessPoolExecutor; import shutil,zarr,zarr.codecs
D=S.record['sections']; ZC=json.load(open(B+'data/zcheck.json')); t0=np.array([-94737.1435058594,-72597.5341796875,-33126.3924609375])/1000; SH=(1400,1600,640); step=.12
SCAN={}
for r_ in json.load(open(B+'rev244/zscan.json')):
    if 'err' not in r_: SCAN.setdefault(r_['s'],{})[r_['st']]=r_['best']
BROKEN={(s,'LEC') for s in ('34','36','38','72','73','105')}                 # strips shorter than those of the other stains, contents squeezed: rows of images are missing
def verdict(s):
    q=D[s]; z=ZC.get(s); qc=q.get('qc',{}); why=[]
    if z is None: why.append('no direction check')
    elif not z['r']<-.15: why.append('structure through the slab does not follow the MRI (r %+.2f)'%z['r'])
    elif sum(a<0 for a in z['quad'])<3: why.append('structure through the slab follows the MRI in only %d of 4 quadrants (r %+.2f)'%(sum(a<0 for a in z['quad']),z['r']))
    far=[v for k,v in SCAN.get(s,{}).items() if (s,k) not in BROKEN and abs(v)>=3]
    if len(far)>=2 or (far and len(SCAN[s])==1): why.append('the MRI fits better %s mm along the normal than at the place of the photo'%'/'.join('%+d'%v for v in sorted(set(far))))
    if min(qc.get('outline_dice',[1]))<.8: why.append('outline overlap %.2f'%min(qc['outline_dice']))
    if 'odd_scale' in qc.get('flags',[]): why.append('unnatural scale')
    return why
def piece(a):
    s,st=a; q=D[s]; d=slab(s,st,q['slab'].get('sessions',{}).get(st,q['slab']['session']),np.array(q['slab']['matrix']),np.array(q['mri']['matrix'])); f,L=d['fld'],d['L']; sp=np.array(L[0]['scale']); mos=IL.stitch(EV.with_model(f,L),[x['tr'] for x in L],sp); H,W=f.tissue.shape; c=np.array([[x,y,z,1] for x in (0,W*sp[2]/1000) for y in (0,H*sp[1]/1000) for z in (d['mid'][2]-2,d['mid'][2]+2)])@d['A'].T; lo=np.maximum(np.floor((c.min(0)[::-1]-t0)/step).astype(int),0); hi=np.minimum(np.ceil((c.max(0)[::-1]-t0)/step).astype(int)+1,SH); Pi=np.linalg.pinv(d['P'][:,:2]); Q=d['Q']; I=[];V=[]
    for z in range(lo[0],hi[0]):
        y,x=np.mgrid[lo[1]:hi[1],lo[2]:hi[2]]; e=np.stack([t0[2]+x*step,t0[1]+y*step,np.full(x.shape,t0[0]+z*step)],-1)-d['P'][:,2]; off=e@d['n']; k=np.abs(off)<=SPACING/2+.01
        if not k.any(): continue
        u=(e[k]@Pi.T)@Q[:,:2].T+Q[:,2]; iy,ix=u[:,1]*1000/sp[1]-.5,u[:,0]*1000/sp[2]-.5; ok=(iy>0)&(iy<H-1)&(ix>0)&(ix<W-1); r=.5-off[k]/SPACING; top,bot=[ndi.map_coordinates(g,[iy,ix],order=1) for g in (f.top_um,f.bottom_um)]; zz=(top+np.clip(r,.04,.96)*(bot-top))/sp[0]-.5; v=ndi.map_coordinates(mos,[zz,iy,ix],order=1); g=np.where(ok&(v>0),np.clip((v-d['b'])/d['signal'],0,60)*1000,0); td=ok&(v>0)&(ndi.map_coordinates(f.tissue.astype(np.float32),[iy,ix],order=1)>.5); g=np.where(td,np.maximum(g,1),g); m=td|(g>120); I.append(np.ravel_multi_index((np.full(k.sum(),z)[m],y[k][m],x[k][m]),SH)); V.append(g[m].astype(np.uint16))
    return s,np.concatenate(I),np.concatenate(V)
def write(V,out,name):
    shutil.rmtree(out,ignore_errors=True); g=zarr.open_group(out,mode='w',zarr_format=3); ds=[]; w=V
    for lv in range(5):
        up=tuple(-(-n//64)*64 for n in w.shape); a=g.create_array(str(lv),shape=(1,1,*w.shape),chunks=(1,1,64,64,64),shards=(1,1,*up),dtype='uint16',fill_value=0,compressors=zarr.codecs.BloscCodec(cname='zstd',clevel=5,shuffle='shuffle',typesize=2),dimension_names=['t','c','z','y','x']); a[0,0]=w; f=2**lv; um=step*1000
        ds.append(dict(path=str(lv),coordinateTransformations=[dict(type='sequence',input=dict(path=str(lv)),output=dict(name='physical'),transformations=[dict(type='scale',scale=[1.,1.]+[um*f]*3),dict(type='translation',translation=[0.,0.]+[float(q*1000+um*(f-1)/2) for q in t0])])]))
        if lv<4: q=np.pad(w,[(0,n%2) for n in w.shape]); s=[n//2 for n in q.shape]; r=q.reshape(s[0],2,s[1],2,s[2],2); c=(r>0).sum((1,3,5),dtype=np.uint8); w=np.where(c>=2,r.sum((1,3,5),dtype=np.uint32)/np.maximum(c,1),0).astype(np.uint16)
    g.attrs['ome']=dict(version='0.6',multiscales=[dict(name=name,type='mean of voxels with data',coordinateSystems=[dict(name='physical',axes=[dict(name='t',type='time',unit='second'),dict(name='c',type='channel'),*[dict(name=x,type='space',unit='micrometer') for x in 'zyx']])],datasets=ds)])
if __name__=='__main__':
    bad={s:verdict(s) for s in D if verdict(s)}; good=[s for s in sorted(D,key=int) if s not in bad]; assert not set(good)&{'155','156','157'}; json.dump(dict(passed=good,failed=bad),open(B+'stack/verdict.json','w'),indent=1); print(len(good),'slabs pass;',len(bad),'left out:',bad,flush=True)
    INFO={(r['sample'],r['stain']):r for r in json.load(open(B+'stack/slabs.json')) if 'err' not in r}; mri=state([])['layers'][0]
    for st in (os.environ.get('STAINS') or 'NN YO LEC').split():
        have=[s for s in good if (s,st) in INFO and (s,st) not in BROKEN]; V=np.zeros(SH,np.uint16).ravel(); n=np.zeros(1,int)
        with ProcessPoolExecutor(12) as ex:
            for s,i,v in ex.map(piece,[(s,st) for s in have]): k=v>V[i]; V[i[k]]=v[k]
        V=V.reshape(SH); write(V,B+f'stack/mitu01_{st}.ome.zarr',f'MITU01 slabs, {st}'); ov=dict(type='image',name=f'slabs {st}, overview',source=f'http://127.0.0.1:8123/s/mitu01_{st}.ome.zarr/|zarr3:',opacity=1,shader='#uicontrol invlerp normalized(range=[250,1900])\nvoid main() {\n  if (toRaw(getDataValue()) == 0u) { emitTransparent(); return; }\n  emitGrayscale(normalized());\n}')
        L=[dict(INFO[s,st]['layer'],archived=True) for s in have]; json.dump(state([ov]+L,pos=(5000,20000,-12000),scale=320),open(B+f'stack/mitu01_{st}.json','w')); print(st,len(have),'slabs,',sum(INFO[s,st]['strips'] for s in have),'strips; missing this stain:',[s for s in good if s not in have],'filled %.1f cm3'%((V>0).sum()*step**3/1000),flush=True)
