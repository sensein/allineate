"""Grid period of the mat in patches of a photo (pixels per square along x and y) and its rotation, from the background."""
import sys,glob,re,numpy as np; from PIL import Image; from scipy import ndimage as ndi
import os; B=os.environ['ALIGN_DIR'].rstrip('/')+'/'
def period(p):
    p=p-ndi.gaussian_filter(p,30); p=p*np.outer(np.hanning(p.shape[0]),np.hanning(p.shape[1])); n=4096; F=np.abs(np.fft.fft2(p,(n,n))); fy=np.fft.fftfreq(n); out=[]
    for ax in (1,0):   # peak near the axis, period 40..110 px
        G=F if ax==1 else F.T; k=np.arange(int(n/110),int(n/40)); w=np.r_[0:120,-120:0]; S=G[np.ix_(w,k)]; i,j=np.unravel_index(S.argmax(),S.shape); a=w[i]; b=k[j]
        # refine by centroid
        out.append((n/np.hypot(a,b),np.degrees(np.arctan2(a,b)),float(S.max()/np.median(S))))
    return out
if __name__=='__main__':
    for s in sys.argv[1:]:
        f=glob.glob(B+f'data/photos/*sample-{s}_photo.jpg')[0]; g=np.asarray(Image.open(f).convert('L')).astype(float); H,W=g.shape; print(s)
        for y,x in ((0,0),(0,W//2-300),(0,W-700),(H-500,0),(H-500,W//2-300),(H-500,W-700)):
            r=period(g[y:y+500,x:x+700]); print('  ',(y,x),'x: %.2f px %.2f deg q%.0f   y: %.2f px %.2f deg q%.0f'%(r[0]+r[1]))
