"""Readings (mm in each crop) made before the offsets were opened: (section, crop, name, photo, MRI or None, slab or None)"""
from geom import *; import json; from scipy import ndimage as ndi
RD=[(60,0,'callosal notch',(6.45,7.6),(5.1,6.0),(5.55,5.2)),(60,1,'dark triangle, lower corner',(4.9,9.3),None,(2.6,9.5)),(60,3,'gray fundus, lowest point',(8.0,6.7),(6.9,9.7),(10.6,8.45)),(60,5,'gray tip of sulcus',(5.4,6.7),(5.2,5.6),(7.3,5.6)),
(99,0,'ventricle roof',(9.4,8.0),(8.3,9.2),(6.5,5.55)),(99,1,'dark point in insular sulcus',(8.0,9.7),(7.9,5.3),(7.8,5.5)),(99,2,'junction of sulci',(6.6,7.9),(8.9,5.7),(8.0,9.4)),(99,3,'sulcus end',(9.2,8.4),(4.6,9.5),(7.2,6.9)),(99,4,'gray tip of central sulcus',(8.9,11.9),(6.8,9.0),(9.7,8.8)),(99,5,'dark blob, lower end',(9.3,9.9),(8.1,7.6),(5.6,5.4)),
(128,0,'ventricle tip',(6.1,6.8),(8.5,7.0),(6.6,9.5)),(128,1,'ventricle, upper corner',(4.9,7.9),(5.9,7.7),(5.9,7.6)),(128,1,'ventricle, lower cusp',(4.9,11.1),(6.3,10.5),(6.1,10.6)),(128,3,'sulcus blob, top',(7.8,8.0),(8.2,5.8),(7.4,7.4)),(128,4,'calcarine line, end',(3.0,5.3),(4.4,7.4),(3.2,7.8)),(128,5,'hooked gyrus, gray top',(8.3,4.8),(6.2,1.0),(6.7,4.3)),
(37,0,'dark triangle, lower tip',(6.1,8.6),(8.0,7.8),(6.1,10.4)),(37,1,'medial sulcus, top',(7.5,4.7),(7.0,3.9),(5.4,6.2)),(37,2,'sulcus line, top',(5.1,6.3),(4.5,7.9),None),(37,3,'slit, lower end',(9.1,6.9),(5.5,9.0),(8.0,6.4)),(37,4,'sulcus, lower end',(9.4,8.9),(6.4,9.4),(5.3,7.0)),(37,5,'dot at sulcus end',(8.2,6.1),(9.9,4.7),(5.9,8.45)),
(73,0,'callosal notch',(5.2,8.2),(5.9,8.0),(8.4,8.8)),(73,0,'hole beside the notch',(4.0,6.6),(4.8,6.3),(7.4,7.0)),(73,1,'insular sulcus, end',(5.9,7.0),(5.3,9.4),(9.5,10.1)),(73,2,'gray fundus, lowest point',(6.8,8.9),(6.5,7.1),(8.6,8.5)),(73,3,'temporal-basal notch',(8.5,5.0),(5.2,5.1),(6.3,6.5)),(73,4,'temporal sulcus, end',(6.1,3.9),(6.9,4.1),(7.7,4.7)),(73,5,'cingulate sulcus, tip',(8.4,8.5),(6.5,4.7),(8.2,6.5))]
if __name__=='__main__':
    K=json.load(open(B+'data/blind_key.json')); PX=.25; out=[]
    def at(G,p): c=[[p[1]/PX-.5],[p[0]/PX-.5]]; return (np.array([ndi.map_coordinates(q,c,order=1)[0] for q in G])+.5)*PX
    import sys
    for tag in ('6.0_15','6.0_31','3.0_15','1.5_15'):
        R={}
        for s,i,n,a,m,l in RD:
            p=np.array(a)+K[f'{s},{i},0']
            for k,(link,q) in enumerate((('mri',m),('slab',l))):
                if q is None: continue
                q=np.array(q)+K[f'{s},{i},{k+1}']; G=np.load(B+f'data/five_{link}_{s}_{tag}.npz')['G']; R.setdefault(link,[]).append((s,n,float(np.linalg.norm(q-p)),float(np.linalg.norm(q-at(G,p)))))
        for link,r in R.items():
            v=np.array([x[2:] for x in r]); print(tag,link,'n',len(r),'affine: median %.2f mean %.2f 90th %.2f max %.2f'%(np.median(v[:,0]),v[:,0].mean(),np.percentile(v[:,0],90),v[:,0].max()),'| diffeo: median %.2f mean %.2f 90th %.2f max %.2f'%(np.median(v[:,1]),v[:,1].mean(),np.percentile(v[:,1],90),v[:,1].max()),'better in',int((v[:,1]<v[:,0]).sum()))
            if tag=='6.0_15': print('   per section affine/diffeo',{s:(round(np.median([x[2] for x in r if x[0]==s]),2),round(np.median([x[3] for x in r if x[0]==s]),2)) for s in (37,60,73,99,128)}); print('   worst after',[(x[0],x[1],round(x[2],2),round(x[3],2)) for x in sorted(r,key=lambda x:-x[3])[:4]])
