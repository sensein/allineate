"""Neuroglancer states after the joint fit: five sections (public data), overview per stain, one detail state per slab and stain."""
import os,sys; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B]; os.environ.setdefault('TRANSFORMS',B+'joint/transforms_full.json'); from build_stack import *; from scipy.spatial.transform import Rotation as Ro
T=json.load(open(B+'joint/transforms_full.json'))['sections']; I={(r['sample'],r['stain']):r for r in json.load(open(B+'joint/stack/slabs.json')) if 'err' not in r}; SHOW=json.load(open(B+'joint/stack/shown.json'))
PUBLIC={'NN':'https://dandiarchive.s3.amazonaws.com/zarr/15af0974-845d-4684-80c3-b5f37a13b6a3/', 'YO':'https://dandiarchive.s3.amazonaws.com/zarr/50551cd5-1e92-456f-8425-f72ea51d1b50/', 'LEC':'https://dandiarchive.s3.amazonaws.com/zarr/93b56b07-2ff7-438d-ad89-3ed46bf29ebc/'}
if __name__=='__main__':
    old=json.load(open(sys.argv[1])); L=old['layers'][1:]; ch=[]
    for l in L:
        k=l['name'].split()[1]; n=I[k,'NN']['layer']; p=np.array([0,0,2000.,30000.,50000.,1]); a,b=[np.array(x['source'][4]['transform']['matrix'])[2:]@p for x in (l,n)]; ch.append((k,round(float(np.linalg.norm(a-b)/1000),2)))
    print('five sections moved (mm, at one point):',ch); old['layers'][1:]=[I[l['name'].split()[1],'NN']['layer'] for l in L]; json.dump(old,open(sys.argv[2],'w'),separators=(',',':'))
    n=0; os.makedirs(B+'joint/stack/slab',exist_ok=True); mri=state([])['layers'][0]
    for st in SHOW:
        ov=dict(type='image',name=f'slabs {st}, overview',source=PUBLIC[st]+'|zarr3:',opacity=1,shader='#uicontrol invlerp normalized(range=[250,1900])\nvoid main() {\n  if (toRaw(getDataValue()) == 0u) { emitTransparent(); return; }\n  emitGrayscale(normalized());\n}'); s=state([ov],pos=(5000,20000,-12000),scale=320); json.dump(s,open(B+f'joint/stack/mitu01_{st}.json','w'))
        for k in SHOW[st]:
            P=np.array(T[k]['mri']['matrix']); Q=np.array(T[k]['slab']['matrix']); u,v=[P[:,i]/np.linalg.norm(P[:,i]) for i in (0,1)]; w=np.cross(u,v); w/=np.linalg.norm(w); v=np.cross(w,u); c=[58,38,1] if k not in('57','58','64','81') else [58,38,1]
            json.dump(dict(s,position=[*((P@c)*1000),0],crossSectionOrientation=Ro.from_matrix(np.c_[u,v,w]).as_quat().tolist(),crossSectionScale=100,layout='xy',layers=[mri,I[k,st]['layer']]),open(B+f'joint/stack/slab/{st}_{int(k):03d}.json','w')); n+=1
    print(n,'detail states')
