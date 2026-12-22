"""Poses of the photos in the MRI. A pose maps photo coordinates (x right, y down; mm on the 2 mm mat, from the first pixel's corner) to RAS mm of the
EPIC flip-2 volume: ras = P @ [x, y, 1], P is 3 x 3."""
import numpy as np,nibabel as nib
import os; B=os.environ['ALIGN_DIR'].rstrip('/')+'/'
AFF48=nib.load(B+'data/mri/flip2_048.nii.gz').affine
def tiltmat(pitch,yaw):
    p,y=np.radians([pitch,yaw]); return np.array([[np.cos(p),-np.sin(p),0],[np.sin(p),np.cos(p),0],[0,0,1]])@np.array([[np.cos(y),0,-np.sin(y)],[0,1,0],[np.sin(y),0,np.cos(y)]])
def pose_to_P(pitch,yaw,pos,fl,sc,rot,j0,j1,cen):
    M=tiltmat(pitch,yaw); cn=(np.array([240,220,120])-1)/2; co=(np.array([200,175,80])-1)/2; th=np.radians(rot); Rm=np.array([[np.cos(th),-np.sin(th)],[np.sin(th),np.cos(th)]])*(.96/.48)/sc
    if fl: Rm=Rm@np.diag([1.,-1.])
    j=np.array([j0 if j0<128 else j0-256,j1 if j1<128 else j1-256])
    def f(x,y):                                   # photo mm -> photo pixel (.48) -> template -> tilted volume -> index96 -> index48 -> RAS
        p=np.array([y/.48-.5,x/.48-.5]); q=np.linalg.solve(Rm,p-np.array(cen))+64; n=np.array([pos,*(q+j)]); i=(M@(n-cn)+co)*2+.5; return (AFF48@np.array([i[0],349-i[1],i[2],1]))[:3]
    o=f(0,0); return np.stack([f(1,0)-o,f(0,1)-o,o],1)
def coarse():
    F=np.load(B+'data/full.npz'); d=np.load(B+'data/photo_templates.npz'); out={}
    for i,s in enumerate(F['S']):
        pr=F['a']+F['k']*(s-90); w=np.arange(F['real'].shape[1]); sc=np.where(np.abs(w-pr)<=5,F['real'][i],-1); pos=int(sc.argmax()); ys,xs=np.nonzero(d[f'm{i}']); out[int(s)]=dict(P=pose_to_P(*F['tilt'],pos,*F['real_pose'][i,pos],(ys.mean(),xs.mean())),score=float(sc[pos]),pos=pos)
    return out
