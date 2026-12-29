"""Direction of slab z against the section normal, from how borders move in the plane between the two faces of a slab (contrast free).
v = in-plane shift of structure per mm of depth, from the structure tensor (Lucas-Kanade) with the depth slope of locally normalised images. Same for the
MRI along the section normal n. Statistic r = weighted correlation of the two shift fields after removing an affine trend; r > 0: z runs along +n."""
import sys,os,json,re,glob; B=__import__('os').environ['ALIGN_DIR'].rstrip('/')+'/'; sys.path[:0]=[B+'wt-follow/src',B+'wt-follow/scripts']
import numpy as np; from scipy import ndimage as ndi; import importlib.util
sp_=importlib.util.spec_from_file_location('sectr',B+'wt-align/src/allineate/section_transform.py'); ST=importlib.util.module_from_spec(sp_); sys.modules['sectr']=ST; sp_.loader.exec_module(ST)
PX=.12; S=ST.Sections.load(os.environ.get('TRANSFORMS',B+'wt-align/docs/models/runs/alignment/transforms.json')); AFF=np.array(json.load(open(B+'dandi108/000108/derivatives/EPIC/sub-MITU01/ses-MRI/anat/sub-MITU01_ses-MRI_flip-2_VFA.json'))['Affine']['nifti_voxel_to_scanner_RAS_mm'])
V=None
def vol():
    global V
    if V is None: V=np.load(B+'data/mri/flip2_012.npy',mmap_mode='r')
    return V
def grid(w,h): return np.meshgrid((np.arange(int(w/PX))+.5)*PX,(np.arange(int(h/PX))+.5)*PX)
def mri_stack(link,X,Y,off):
    """MRI at offsets (mm) along n = c0 x c1 of the section, on photo points"""
    r=link.forward(np.stack([X,Y],-1)); M=link.matrix; n=np.cross(M[:,0],M[:,1]); n/=np.linalg.norm(n); I=np.linalg.inv(AFF); v=vol(); i0=r@I[:3,:3].T+I[:3,3]; d=I[:3,:3]@n; out=[]
    lo=np.floor(i0.reshape(-1,3).min(0)-abs(d)*max(map(abs,off))).astype(int)-2; hi=np.ceil(i0.reshape(-1,3).max(0)+abs(d)*max(map(abs,off))).astype(int)+3; lo=np.maximum(lo,0); sub=np.asarray(v[lo[0]:hi[0],lo[1]:hi[1],lo[2]:hi[2]])
    for o in off: out.append(ndi.map_coordinates(sub,np.moveaxis(i0+o*d-lo,-1,0),order=1,mode='nearest'))
    return np.array(out)
def norm(x,m,mm=3.0):
    s=mm/PX; f=lambda q:ndi.gaussian_filter(q,s,truncate=3); d=np.maximum(f(m.astype(np.float32)),1e-3); l=np.where(m,np.log(np.maximum(x,1)),0).astype(np.float32); mu=f(l)/d; sd=np.sqrt(np.maximum(f(np.where(m,(l-mu)**2,0))/d,1e-8)); g=np.median(sd[m]); return np.where(m,np.clip((l-mu)/np.maximum(sd,.5*g),-2.5,2.5),0)
def flow(st,z,m,win=1.0,pre=.25):
    """st: images over depth z (mm). Returns shift per mm (x, y) and its weight"""
    I=np.array([ndi.gaussian_filter(norm(x,m),pre/PX) for x in st]); zc=z-z.mean(); Iz=np.tensordot(zc,I,1)/(zc**2).sum(); M=I.mean(0); gy,gx=np.gradient(M,PX); e=ndi.binary_erosion(m,iterations=int(.6/PX)); f=lambda q:ndi.gaussian_filter(np.where(e,q,0),win/PX,truncate=3); a,b,c=f(gx*gx),f(gx*gy),f(gy*gy); p,q=f(gx*Iz),f(gy*Iz); lam=.05*np.median((a+c)[e])+1e-9; a=a+lam;c=c+lam; D=a*c-b*b; return np.stack([-(c*p-b*q)/D,-(a*q-b*p)/D],-1),np.where(e,(a+c),0)
def stat(v1,w1,v2,w2,step=4):
    w=np.sqrt(w1*w2)[::step,::step]; k=w>np.percentile(w[w>0],30); w=w[k]; w=np.minimum(w,np.percentile(w,90)); yy,xx=np.nonzero(k); A=np.c_[np.ones(len(xx)),xx/100,yy/100]; r=[]
    for v in (v1,v2):
        q=np.clip(v[::step,::step][k],-2,2); c=[np.linalg.lstsq(A*w[:,None]**.5,q[:,j]*w**.5,rcond=None)[0] for j in (0,1)]; r.append(q-A@np.array(c).T)
    a,b=r; return float((w[:,None]*a*b).sum()/np.sqrt((w[:,None]*a*a).sum()*(w[:,None]*b*b).sum()))
def rnd(shape,sig_mm,amp,rng): f=np.stack([ndi.gaussian_filter(rng.normal(size=shape),sig_mm/PX) for _ in (0,1)],-1); return f/f.std()*amp
def tissue(x): return ndi.binary_opening(ndi.gaussian_filter(x,2)>18.3,iterations=2)
