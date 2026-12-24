"""Joint fit of the planes of all sections. Unknown per slab: height at the block's axis and two slopes (mm per 30 mm). Data: each slab's own plane in the MRI,
from the photo and from the slab itself (median of its stains). Prior: consecutive numbers are parallel up to a slow bend, and lie one section apart.
Robust (Student t, 3 degrees of freedom) by reweighting; no overlap by a one-sided penalty."""
from metrics import *; import glob
REFA,REFB=3.5,0.; AR={s:PH[s]['mask'].sum()*.48**2/100 for s in PH}
def coef(P): c,_=plane(P,s=next(iter(PH))); return np.array([c[0]+c[1]*REFA+c[2]*REFB,30*c[1],30*c[2]])
def cen(s,P): _,m=plane(P,s=s); return np.array([(AA[m].mean()-REFA)/30,(BB[m].mean()-REFB)/30])
def own(which=None):
    """{sample: {source: (coefficients, centre)}}"""
    out={}
    for s in REC:
        f=B+f'joint/own/{s}.json'; c0=cen(s,P0[s]); out[s]=dict(old=coef(P0[s]),cen=c0)
        if os.path.exists(f):
            o=json.load(open(f)); st=[coef(np.array(v['photo_to_mri'])) for k,v in o.items() if k!='photo']; out[s]['photo']=coef(np.array(o['photo']['photo_to_mri']))
            if st: L=np.array([1,*c0]); a=np.array([[x@L,x[1],x[2]] for x in st]); m=np.median(a,0); out[s]['slab']=np.array([m[0]-m[1:]@c0,*m[1:]]); out[s]['spread']=np.ptp(a,0).tolist() if len(a)>1 else None
    return out
import os
FLOOR=.90; ORDER={'158':159,'159':158}                                       # place in the row when it is not the number (see swap test)
def idx(s): return ORDER.get(s,int(s))
def solve(O,S,hp,drop=(),breaks=(),it=30,hinge=True,extra=None,Tk=None):
    """S: samples in the fit; drop: samples whose own data are left out. hp: noise of old/slab planes, prior widths"""
    S=sorted(S,key=idx); n=len(S); N=3*n+n; ix={s:i for i,s in enumerate(S)}                       # last n: local spacing
    rows,y,sd,rob=[],[],[],[]
    def add(cols,v,e,r): rows.append(cols); y.append(v); sd.append(e); rob.append(r)
    for s in S:
        i=3*ix[s]
        if s in drop: continue
        rr=(48/AR[s])**.5; u,t=O[s]['cen']
        for src in ('old','photo','slab'):
            if src not in O[s]: continue
            c=O[s][src]; add([(i,1),(i+1,u),(i+2,t)],c[0]+u*c[1]+t*c[2],hp[src][0],1); add([(i+1,1)],c[1],hp[src][1]*rr,1); add([(i+2,1)],c[2],hp[src][2]*rr,1)
    for a,b in zip(S,S[1:]):
        k=idx(b)-idx(a); i,j,q=3*ix[a],3*ix[b],3*n+ix[a]; f=(1e3 if (a,b) in breaks else 1); step=0 if Tk is None else (Tk[a]+Tk[b])/2-SP
        add([(j,1),(i,-1),(q,-k)],step,hp['step']*k**.5,0); add([(j+1,1),(i+1,-1)],0,hp['bend'][0]*k**.5*f,0); add([(j+2,1),(i+2,-1)],0,hp['bend'][1]*k**.5*f,0); add([(q+1,1),(q,-1)],0,hp['dspace']*k**.5,0)
    for s in S: add([(3*n+ix[s],1)],SP,.15,0)
    base=len(rows); G=np.zeros((base,N)); 
    for r,c in enumerate(rows):
        for a_,v in c: G[r,a_]+=v
    y=np.array(y); sd=np.array(sd); rob=np.array(rob,bool); w=np.ones(base); nu=3.; act=[]
    for q in range(it):
        W=w/sd**2; A=(G*W[:,None]).T@G; b=(G*W[:,None]).T@y
        for v,rhs in act: A+=np.outer(v,v)/.02**2; b+=v*rhs/.02**2
        x=np.linalg.solve(A,b); e=(y-G@x)/sd; w=np.where(rob,(nu+1)/(nu+e**2),1.); act=[]
        if hinge:
            for a,b_ in zip(S,S[1:]):
                k=idx(b_)-idx(a); i,j=3*ix[a],3*ix[b_]
                for u in (-1.2,-.6,0,.6,1.2):
                    for t in (-1.,-.5,0,.5,1.):
                        v=np.zeros(N); v[j]=1;v[i]=-1;v[j+1]=u;v[i+1]=-u;v[j+2]=t;v[i+2]=-t
                        if v@x<FLOOR*k: act.append((v,FLOOR*k))
    cov=np.linalg.inv(A); return {s:x[3*ix[s]:3*ix[s]+3] for s in S},{s:cov[3*ix[s]:3*ix[s]+3,3*ix[s]:3*ix[s]+3] for s in S},{s:x[3*n+ix[s]] for s in S},float(np.where(rob,(nu+1)/2*np.log1p(e**2/nu),e**2/2).sum())
def dist(c1,c2,s,m=None): m=plane(P0[s],s=s)[1] if m is None else m; d=c1-c2; q=d[0]+d[1]*(AA[m]-REFA)/30+d[2]*(BB[m]-REFB)/30; return float(np.sqrt((q**2).mean()))
def interp(O,S,s,src='old'):
    S=sorted((t for t in S if t!=s),key=idx); a=[t for t in S if idx(t)<idx(s)]; b=[t for t in S if idx(t)>idx(s)]
    if not a or not b: q=(a[-2:] if a else b[:2]); q=sorted(q,key=idx)
    else: q=[a[-1],b[0]]
    f=(idx(s)-idx(q[0]))/(idx(q[1])-idx(q[0])); return O[q[0]][src]*(1-f)+O[q[1]][src]*f
D2=30/57.3                                      # mm per 30 mm for one degree
HP0=dict(old=(.3,1.0*D2,.8*D2),photo=(.45,1.2*D2,1.0*D2),slab=(.6,1.5*D2,1.5*D2),step=.06,bend=(.1,.06),dspace=.005)
def consensus(O,s,skip81=True):
    a=[(O[s][k],1/np.array(HP0[k])**2) for k in ('old','photo','slab') if k in O[s] and not (s=='81' and k=='slab')]; u=O[s]['cen']; T=lambda c:np.array([c[0]+c[1:]@u,*c[1:]]); w=sum(q for _,q in a); m=sum(T(c)*q for c,q in a)/w; return np.array([m[0]-m[1:]@u,*m[1:]])
