"""Landmarks placed by eye (by a model, not an expert) on the photo and on the MRI resampled at the coarse pose, before any fine fit.
Pixel positions in fig/lm_<s>.png (8 px per mm; the MRI panel starts OFF px down)."""
import numpy as np; from geom import *
OFF={37:534,60:602,73:628,99:668,128:624}
L={37:[('buried sulcus, dark triangle',(510,290),(512,820)),('lateral sulcus fundus',(580,338),(605,868)),('medial sulcus top, left',(265,440),(263,963)),('medial sulcus top, right',(455,405),(460,935)),('inferior sulcus fundus',(178,340),(190,866)),('superior notch between gyri',(685,385),(690,908)),('inferior medial corner',(80,468),(75,998))],
60:[('callosal notch',(512,435),(500,1030)),('callosum stump, corner',(515,543),(500,1138)),('cingulate block, corner',(650,535),(630,1135)),('superior sulcus, gray end',(645,385),(630,1000)),('buried sulcus, dark triangle',(570,270),(572,880)),('putamen, lateral edge',(250,430),(257,1010)),('opercular gray, end',(408,325),(415,922)),('frontal sulcus, gray end',(500,320),(510,930)),('superior notch between gyri',(800,435),(775,1048)),('basal corner',(240,545),(232,1125))],
73:[('callosal notch',(571,460),(573,1080)),('callosum stump, corner',(585,567),(593,1193)),('frontal sulcus, gray end',(660,375),(650,1005)),('basal ganglia, medial corner',(337,572),(345,1188)),('insular sulcus, end',(448,304),(460,926)),('temporal-basal notch',(262,447),(280,1070)),('temporal sulcus, gray end',(138,430),(150,1035)),('superior notch between gyri',(850,375),(833,985)),('cingulate sulcus, top',(683,500),(690,1119))],
99:[('ventricle roof',(545,463),(545,1128)),('insular sulcus, dark point 1',(450,275),(440,955)),('insular sulcus, dark point 2',(380,330),(377,1012)),('insular gray, end',(470,400),(470,1075)),('temporal sulcus, dark blob',(187,350),(205,1013)),('central sulcus, gray tip',(565,330),(560,1018)),('hippocampal fissure, top',(225,445),(225,1117)),('gray island',(540,200),(520,878)),('inferior sulcus, tip',(115,383),(130,1055))],
128:[('ventricle, inferior tip',(303,390),(310,1010)),('ventricle, upper corner',(402,365),(395,988)),('ventricle, lower corner',(400,402),(400,1022)),('sulcus in U-shaped gyrus',(560,205),(547,818)),('superior sulcus, end',(620,298),(613,915)),('medial sulcus, dark blob',(258,450),(272,1050)),('gray island',(540,380),(545,1000)),('calcarine line, middle',(465,452),(468,1068)),('hooked sulcus, top',(370,440),(380,1040))]}
def table(C):
    out=[]
    for s,q in L.items():
        for n,a,b in q: xy=np.array(a)/8; m=np.array([b[0]/8,(b[1]-OFF[s])/8,1]); out.append((s,n,xy,C[s]['P']@m))
    return out
def errors(Pf,T):
    """Pf(s, xy) -> ras. Returns per landmark: distance, in-plane part, through-plane part (mm)"""
    r=[]
    for s,n,xy,ras in T:
        e=Pf(s,xy)-ras; P=C0[s]['P']; nrm=np.cross(P[:,0],P[:,1]); nrm/=np.linalg.norm(nrm); t=e@nrm; r.append((s,n,float(np.linalg.norm(e)),float(np.linalg.norm(e-t*nrm)),float(t)))
    return r
C0=coarse()
def show(r,tag):
    for s in L: v=[x[2] for x in r if x[0]==s]; print(f'  {tag} section {s}: n {len(v)} median {np.median(v):.2f} mean {np.mean(v):.2f} max {max(v):.2f} mm')
    v=[x[2] for x in r]; print(f'  {tag} ALL: median {np.median(v):.2f} mean {np.mean(v):.2f} 90th {np.percentile(v,90):.2f} max {max(v):.2f} mm')
if __name__=='__main__':
    T=table(C0); r=errors(lambda s,xy:C0[s]['P']@np.r_[xy,1],T); show(r,'coarse')
