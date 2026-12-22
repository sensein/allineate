import numpy as np,glob,re,os,nibabel as nib; from PIL import Image; from scipy import ndimage as ndi
import os; B=os.environ['ALIGN_DIR'].rstrip('/')+'/'
from grid import period
def msmooth(x,m,s): d=ndi.gaussian_filter(m.astype(float),s); return ndi.gaussian_filter(np.where(m,x,0.),s)/np.maximum(d,1e-3)
def localnorm(x,m,mm,px):
    s=mm/px; mu=msmooth(x,m,s); sd=np.sqrt(np.maximum(msmooth((x-mu)**2,m,s),1e-8)); g=np.median(sd[m]); return np.where(m,np.clip((x-mu)/np.maximum(sd,.5*g),-2.5,2.5),0)
def photo(s,out=0.25,square=2.0,sess=None):
    """photo at `out` mm per pixel (if a square of the mat is `square` mm): lightness, mask, scale info"""
    f=sorted(glob.glob(B+f'data/photos/*sample-{s}_photo.jpg'))[0]; im=Image.open(f).convert('RGB'); a=np.asarray(im).astype(np.float32); g=a.mean(2); H,W=g.shape
    P=[]
    for y,x in ((0,0),(0,W//2-300),(0,W-700),(H-500,0),(H-500,W//2-300),(H-500,W-700)):
        r=period(g[y:y+500,x:x+700]); P+=[q[0] if q[0]>55 else 2*q[0] for q in r]
    P=np.array(P); p=float(np.median(P)); mmpx=square/p
    f_=out/mmpx; sh=(int(H/f_),int(W/f_)); im2=np.asarray(im.resize((sh[1],sh[0]),Image.LANCZOS)).astype(np.float32)
    # tissue: warm and bright; the mat's lines are neutral gray
    R,G,Bl=im2[...,0],im2[...,1],im2[...,2]; warm=R-Bl; L=im2.mean(2); lo=ndi.median_filter(L,int(1.6/out)|1); m=(lo>np.percentile(lo,20)+35); m=ndi.binary_opening(m,iterations=int(.8/out)); lab,n=ndi.label(m); sz=ndi.sum(m,lab,range(1,n+1)); keep=np.isin(lab,1+np.nonzero(sz>40/out**2)[0]); keep=ndi.binary_fill_holes(keep) & (ndi.gaussian_filter(L,2)>np.percentile(lo,20)+30)
    return dict(L=L,warm=warm,mask=keep,mm=out,period=p,spread=float(np.ptp(np.percentile(P,[10,90]))/p),rgb=im2.astype(np.uint8))
def mri():
    im=nib.load(B+'data/mri/flip2_048.nii.gz'); v=im.get_fdata(dtype=np.float32); return v[:,::-1,:],im.affine   # A, S (up), R
