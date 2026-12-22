from geom import *; import json,re
def slab_pose(pose,cen):
    """2 x 3 affine from photo mm (x, y) to slab mm (x along the strips, y across them; from the slab's first voxel corner)"""
    fl,sc,rot,j0,j1=pose; th=np.radians(rot); Rm=np.array([[np.cos(th),-np.sin(th)],[np.sin(th),np.cos(th)]])*2/sc
    if fl: Rm=Rm@np.diag([1.,-1.])
    j=np.array([j0-256 if j0>=128 else j0,j1-256 if j1>=128 else j1])
    def f(x,y): q=np.array([y/.96-.5,x/.96-.5])-j; p=Rm@(q-64)+np.array(cen); return (p[::-1]+.5)*.48
    o=f(0,0); return np.stack([f(1,0)-o,f(0,1)-o,o],1)
