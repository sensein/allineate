import sys,os,json,glob,re; B=os.environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B]; import numpy as np; from scipy import ndimage as ndi; from concurrent.futures import ProcessPoolExecutor
PX=.36; REC=json.load(open(B+'data/transforms_all.json'))['sections']; HELD={'155','156','157'}
def edges(x,m,sig=.5):
    """direction of borders as a double angle, so that bright-to-dark and dark-to-bright count the same; strength evened out over 3 mm"""
    if m.sum()<200: return np.zeros((2,*x.shape),np.float32)
    l=np.where(m,x,np.percentile(x[m],2)); g=ndi.gaussian_filter(l,sig/PX); gy,gx=np.gradient(g); a=np.hypot(gx,gy); s=np.sqrt(ndi.gaussian_filter(a*a,3/PX))+.15*np.median(a[m]); a=np.maximum(a,1e-9); return np.array([(gx*gx-gy*gy)/a/s,2*gx*gy/a/s],np.float32)
def match(E,F,ma,rad,win=3.2,step=4):
    """best shift d (mm; x, y) of small windows with F(x + d) like E(x), its agreement, and the agreement of the best place at least 1.5 mm away"""
    G=lambda q:ndi.gaussian_filter(q,win/PX,truncate=2.)[::step,::step]; R=int(round(rad/PX)); D=[(i,j) for i in range(-R,R+1) for j in range(-R,R+1) if i*i+j*j<=R*R]; P=[np.pad(b,R) for b in F]; h,w=ma.shape; A=[a*ma for a in E]; ea=G(sum(a*a for a in A)); C=[]
    for i,j in D: b=[p[R+i:R+i+h,R+j:R+j+w] for p in P]; C.append(G(sum(x*y for x,y in zip(A,b)))/np.sqrt(np.maximum(ea*G(sum(y*y*ma for y in b)),1e-9)))
    C=np.array(C,np.float32); D=np.array(D)[:,::-1]*PX; k=C.argmax(0); pk=C.max(0); far=np.zeros_like(pk)
    for q in np.unique(k): far=np.where(k==q,np.where((np.linalg.norm(D-D[q],axis=1)>1.5)[:,None,None],C,-1).max(0),far)
    return D[k],pk,far
def sheet(f,X,Y,A=np.eye(2),t=np.zeros(2),i=(3,4,5)):
    d=np.load(f); u=np.stack([X,Y],-1)@np.asarray(A).T+t; ij=[(u[...,1]-d['off'][1])/d['sp'][1]-.5,(u[...,0]-d['off'][2])/d['sp'][2]-.5]; q=np.log(np.maximum(ndi.map_coordinates(d['sh'][list(i)].mean(0),ij,order=1)-float(d['bg']),.05*float(d['signal']))); return q,ndi.map_coordinates(d['tissue'].astype(np.float32),ij,order=1)>.5
def file(s,st): f=glob.glob(B+f'joint/sheets/{s}_{st}_*.npz'); return f[0] if f else None
