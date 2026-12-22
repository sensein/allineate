"""Offset (mm, along n, + = back) of the slab's middle surface from the plane of the affine fit: maximum of normalised mutual information, summed over depths with z to the front."""
from zreal import *
def nmi(a,b,n=40):
    H,_,_=np.histogram2d(a,b,bins=n); p=H/H.sum(); hx=-(p.sum(1)*np.log(p.sum(1)+1e-12)).sum(); hy=-(p.sum(0)*np.log(p.sum(0)+1e-12)).sum(); return (hx+hy)/(-(p*np.log(p+1e-12)).sum())
def go(a):
    s,st,ses=a; L=EV.load(B+'data/evalcache2','sub-MITU01',s,st,session=ses); fld=IL.estimate(EV.strips_of(L),L[0]['scale']); sp=np.array(L[0]['scale']); mos=IL.stitch(EV.with_model(fld,L),[q['tr'] for q in L],sp); X,Y=grid(min(4032*D[s]['mm_per_px'][0],125),min(3024*D[s]['mm_per_px'][1],85)); X,Y=X[::2,::2],Y[::2,::2]; u=S.slab[s].forward(np.stack([X,Y],-1)); ij=[u[...,1]*1000/sp[1]-.5,u[...,0]*1000/sp[2]-.5]; T=fld.record['thickness_um']/1000; f=np.linspace(.2,.8,5); o=np.arange(-1.2,1.21,.1); q=[ndi.map_coordinates(IL.sheet(mos,fld,sp,float(x)),ij,order=1) for x in f]; tis=ndi.map_coordinates(fld.tissue.astype(float),ij,order=1)>.5; pos=np.round(np.arange(-1.8,1.81,.1),2); M=mri_stack(S.mri[s],X,Y,pos); m=tis&np.all([ndi.gaussian_filter(x,1)>18.3 for x in M[::6]],0)&(np.min(q,0)>fld.background+8); nl=lambda x:norm(np.maximum(x,1),m,4.)[m]; Q=[nl(x-fld.background) for x in q]; W=[nl(x) for x in M]; K=np.array([[nmi(a_,b_) for b_ in W] for a_ in Q]); out={}
    for d in (-1,1): tot=np.array([np.mean([np.interp(c+d*.953*(x-.5),pos,K[i]) for i,x in enumerate(f)]) for c in o]); i=int(np.clip(tot.argmax(),1,len(o)-2)); e=tot[i-1]-2*tot[i]+tot[i+1]; out[d]=(float(o[i]+.05*(tot[i-1]-tot[i+1])/e),float(tot.max()))
    return a,out,T
if __name__=='__main__':
    K=[tuple(r['k']) for r in json.load(open(B+'data/zreal.json'))]
    with ProcessPoolExecutor(5) as ex: R=list(ex.map(go,K))
    for a,o,T in R: print(a[:2],'mid at %+.2f mm (NMI %.4f)'%o[-1],' if z ran back: %+.2f (%.4f)'%o[1],'thickness %.2f'%T)
    v=[o[-1][0] for _,o,_ in R]; print('median offset %+.2f, NN only %+.2f'%(np.median(v),np.median([o[-1][0] for a,o,_ in R if a[1]=='NN'])),'direction right by NMI in',sum(o[-1][1]>o[1][1] for _,o,_ in R),'of',len(R)); json.dump([[a,{str(k):v for k,v in o.items()},T] for a,o,T in R],open(B+'data/zmid.json','w'))
